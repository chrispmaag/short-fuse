import { afterEach, describe, expect, it, vi } from 'vitest';
import { decideAI } from '../../src/engine/ai';
import { legalIntents } from '../../src/engine/game';
import { makeRng } from '../../src/engine/rng';
import { projectView } from '../../src/engine/view';
import { wireValue } from '../../src/engine/types';
import {
  MAX_CHAT_LENGTH,
  MAX_NAME_LENGTH,
  PRESETS,
  type ChatMessage,
  type GameSession,
  type GameState,
  type PlayerId,
  type PlayerView,
  type SessionStatus,
  type SetupConfig,
  type TableSeat,
  type WireRef,
} from '../../src/engine/types';
import { createMemoryListener, createMemoryPair, withHeartbeat, type MemoryEnd, type Transport } from '../../src/net/transport';
import { sanitizeChat, sanitizeIntent, sanitizeSeats, sanitizeTableSize, type NetMessage } from '../../src/net/protocol';
import { cleanName, uniqueNames } from '../../src/net/host';
import {
  AI_NAME,
  CODE_ALPHABET,
  hostOnline,
  hostWithListener,
  isValidCode,
  joinOnline,
  joinWithTransport,
  normalizeCode,
  randomCode,
  startVsAI,
} from '../../src/net/session';

const setupOf = (id: string): SetupConfig => PRESETS.find((p) => p.id === id)!.setup;
const STD = setupOf('standard');
const flush = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Tracked {
  session: GameSession;
  view: () => PlayerView | null;
  seats: () => TableSeat[] | null;
  chat: () => ChatMessage[];
  statuses: SessionStatus[];
}

/** Keeps the latest view / seats / chat and the status history a session has pushed. */
function track(session: GameSession): Tracked {
  let latest: PlayerView | null = null;
  let seats: TableSeat[] | null = null;
  let chat: ChatMessage[] = [];
  const statuses: SessionStatus[] = [];
  session.subscribe((v) => (latest = v));
  session.onSeats((s) => (seats = s));
  session.onStatus((s) => statuses.push(s));
  session.onChat((m) => (chat = m));
  return { session, view: () => latest, seats: () => seats, chat: () => chat, statuses };
}

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await flush(1);
  }
}

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length) disposers.pop()!();
});

interface Table {
  listener: ReturnType<typeof createMemoryListener>;
  host: Tracked;
  guests: Tracked[];
  /** Every message each guest received, in order. */
  inboxes: NetMessage[][];
  join(name: string): Promise<Tracked>;
}

async function openTable(
  seed: number | undefined,
  guestNames: string[],
  setup: SetupConfig = STD,
  hostName = 'Hosty',
  extra: { players?: number; aiDelayMs?: number } = {},
): Promise<Table> {
  const listener = createMemoryListener();
  const hostSession = hostWithListener(listener, { name: hostName, setup, seed, ...extra });
  disposers.push(() => hostSession.dispose());
  const table: Table = {
    listener,
    host: track(hostSession),
    guests: [],
    inboxes: [],
    async join(name: string) {
      const end = listener.connect();
      const inbox: NetMessage[] = [];
      end.onMessage((m) => inbox.push(m));
      const session = await joinWithTransport(end, { name });
      disposers.push(() => session.dispose());
      const t = track(session);
      table.guests.push(t);
      table.inboxes.push(inbox);
      return t;
    },
  };
  for (const name of guestNames) await table.join(name);
  await flush();
  return table;
}

/** Whose move it is: the pending chooser, else the current seat. */
function actorOf(s: GameState): PlayerId {
  return s.pending ? s.pending.chooser : s.current;
}

/** Drives both sessions with decideAI until the host's game is over. */
async function playToEnd(host: Tracked, players: Tracked[]): Promise<void> {
  const rands = players.map((_, i) => makeRng(i + 11));
  for (let step = 0; step < 500 && host.session.debugState!()!.phase !== 'over'; step++) {
    const actor = actorOf(host.session.debugState!()!);
    const i = players.findIndex((p) => p.session.me === actor);
    const intent = decideAI(players[i].view()!, rands[i]);
    expect(intent).not.toBeNull();
    expect(await players[i].session.act(intent!)).toEqual({ ok: true });
    await flush();
  }
  expect(host.session.debugState!()!.phase).toBe('over');
}

/** A running-game view must never expose another seat's uncut wires. */
function expectPrivateView(v: PlayerView): void {
  if (v.phase === 'over') return;
  expect(v.final).toBeUndefined();
  for (const seat of v.seats) {
    if (seat.id === v.me) continue;
    for (const stand of seat.stands) for (const slot of stand) if (!slot.cut) expect(slot.wire).toBeNull();
  }
  const json = JSON.stringify(v);
  expect(json).not.toContain('"seed"');
  expect(json).not.toContain('"rng"');
  expect(json).not.toContain('"setAside"');
}

/**
 * On `actor`'s turn in play: two uncut wires of `target`'s hand with the same
 * value that `actor` also holds (for a both-match scanner cut), if any.
 */
function scannerPair(s: GameState, actor: PlayerId, target: PlayerId): { targets: WireRef[]; value: number } | null {
  const mine = new Set<number>();
  s.players[actor].stands.forEach((st) =>
    st.wires.forEach((w, i) => {
      if (!st.cut[i] && w.color === 'blue') mine.add(w.sort);
    }),
  );
  const byValue = new Map<number, WireRef[]>();
  s.players[target].stands.forEach((st, si) =>
    st.wires.forEach((w, i) => {
      if (st.cut[i] || w.color !== 'blue' || !mine.has(w.sort)) return;
      const list = byValue.get(w.sort) ?? [];
      list.push({ player: target, stand: si, slot: i });
      byValue.set(w.sort, list);
    }),
  );
  for (const [value, refs] of byValue) if (refs.length >= 2) return { targets: refs.slice(0, 2), value };
  return null;
}

/** Places the opening info tokens (each seat in setup order) through the given sessions. */
async function finishSetup(host: Tracked, players: Tracked[]): Promise<void> {
  const rands = players.map((_, i) => makeRng(i + 3));
  while (host.session.debugState!()!.phase === 'setup') {
    const cur = host.session.debugState!()!.current;
    const i = players.findIndex((p) => p.session.me === cur);
    if (i < 0) {
      await flush(1);
      continue;
    }
    expect(await players[i].session.act(decideAI(players[i].view()!, rands[i])!)).toEqual({ ok: true });
    await flush();
  }
}

// ---------------------------------------------------------------------------

describe('protocol sanitizing', () => {
  it('keeps only known intent fields with the right types', () => {
    expect(sanitizeIntent({ type: 'setupInfo', wire: { stand: 0, slot: 2, extra: 1 }, player: 1 })).toEqual({
      type: 'setupInfo',
      wire: { stand: 0, slot: 2 },
    });
    expect(sanitizeIntent({ type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 1, x: 'y' }], value: 'yellow', player: 0 })).toEqual({
      type: 'dualCut',
      targets: [{ player: 1, stand: 0, slot: 1 }],
      value: 'yellow',
    });
    expect(sanitizeIntent({ type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 1 }], value: 3, own: { stand: 1, slot: 0 } })).toEqual({
      type: 'dualCut',
      targets: [{ player: 1, stand: 0, slot: 1 }],
      value: 3,
      own: { stand: 1, slot: 0 },
    });
    expect(sanitizeIntent({ type: 'soloCut', value: 4 })).toEqual({ type: 'soloCut', value: 4 });
    expect(sanitizeIntent({ type: 'revealReds', junk: true })).toEqual({ type: 'revealReds' });
    expect(sanitizeIntent({ type: 'choose', option: 1 })).toEqual({ type: 'choose', option: 1 });
    // Unusable shapes.
    for (const bad of [
      null,
      'dualCut',
      { type: 'nope' },
      { type: 'choose', option: -1 },
      { type: 'choose', option: 1.5 },
      { type: 'choose', option: '0' },
      { type: 'soloCut', value: 'red' },
      { type: 'soloCut', value: NaN },
      { type: 'setupInfo', wire: { stand: '0', slot: 1 } },
      { type: 'dualCut', targets: 'x', value: 1 },
      { type: 'dualCut', targets: [{ player: 1, stand: 0 }], value: 1 },
      { type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 0 }], value: { n: 1 } },
      { type: 'dualCut', targets: new Array(65).fill({ player: 1, stand: 0, slot: 0 }), value: 1 },
      { type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 0 }], value: 1, detector: 'laser' },
      { type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 0 }], value: 1, value2: 'red' },
      { type: 'useEquipment' },
      { type: 'useEquipment', use: { id: 'nope' } },
      { type: 'useEquipment', use: { id: 'markerPen' } },
      { type: 'useEquipment', use: { id: 'matchTag', at: { stand: 0 } } },
      { type: 'useEquipment', use: { id: 'wireSwap', give: { stand: 0, slot: 0 } } },
      { type: 'useEquipment', use: { id: 'recharge', seats: [0, '1'] } },
      { type: 'useEquipment', use: { id: 'recharge', seats: new Array(9).fill(0) } },
      { type: 'useEquipment', use: { id: 'teamPing', value: '3' } },
      { type: 'useEquipment', use: { id: 'handOff' } },
      { type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 0 }], value: 1, own: 'x' },
    ]) {
      expect(sanitizeIntent(bad)).toBeNull();
    }
  });

  it('accepts the equipment shapes (v2), copying only known fields', () => {
    const T = [{ player: 1, stand: 0, slot: 0 }];
    expect(sanitizeIntent({ type: 'choose', option: 7 })).toEqual({ type: 'choose', option: 7 });
    expect(sanitizeIntent({ type: 'dualCut', targets: T, value: 4, detector: 'sweep', value2: 'yellow', own: { stand: 0, slot: 1 } })).toEqual({
      type: 'dualCut',
      targets: T,
      value: 4,
      own: { stand: 0, slot: 1 },
      detector: 'sweep',
      value2: 'yellow',
    });
    const sweep = new Array(30).fill(T[0]);
    expect(sanitizeIntent({ type: 'dualCut', targets: sweep, value: 4, detector: 'sweep' })).toMatchObject({ detector: 'sweep' });
    for (const d of ['scanner', 'triple']) expect(sanitizeIntent({ type: 'dualCut', targets: T, value: 4, detector: d })).toMatchObject({ detector: d });
    const at = { stand: 1, slot: 2 };
    const uses = [
      { id: 'mismatchTag', at },
      { id: 'matchTag', at },
      { id: 'markerPen', at },
      { id: 'wireSwap', give: at, with: 1 },
      { id: 'fuseRewind' },
      { id: 'shockAbsorber' },
      { id: 'recharge', seats: [0, 1] },
      { id: 'teamPing', value: 5 },
      { id: 'handOff', next: 1 },
    ];
    for (const use of uses) {
      expect(sanitizeIntent({ type: 'useEquipment', player: 1, use: { ...use, junk: 1 } })).toEqual({ type: 'useEquipment', use });
    }
    // Detector/probe cards are not standalone uses; ranges are left to the engine.
    expect(sanitizeIntent({ type: 'useEquipment', use: { id: 'tripleScanner' } })).toBeNull();
    expect(sanitizeIntent({ type: 'useEquipment', use: { id: 'teamPing', value: 99 } })).toEqual({ type: 'useEquipment', use: { id: 'teamPing', value: 99 } });
  });

  it('cleans chat text', () => {
    expect(sanitizeChat('  hi\n\tthere\u0000!  ')).toBe('hi there !');
    expect(sanitizeChat('a b')).toBe('a b');
    expect(sanitizeChat('   ')).toBeNull();
    expect(sanitizeChat(42)).toBeNull();
    expect(sanitizeChat('x'.repeat(1000))).toHaveLength(MAX_CHAT_LENGTH);
    expect(sanitizeChat('<b>bold</b>')).toBe('<b>bold</b>'); // rendered as text by the UI
  });
});

describe('codes and names', () => {
  it('generates 5-char codes from the unambiguous alphabet', () => {
    for (let i = 0; i < 100; i++) expect(isValidCode(randomCode())).toBe(true);
    for (const ch of 'IL01O') expect(CODE_ALPHABET).not.toContain(ch);
    expect(normalizeCode(' ab-cd e')).toBe('ABCDE');
    expect(isValidCode('ABCD0')).toBe(false);
  });

  it('cleans, defaults and dedupes names', () => {
    expect(cleanName('  Sam   Smith ')).toBe('Sam Smith');
    expect(cleanName('x'.repeat(50))).toHaveLength(MAX_NAME_LENGTH);
    expect(cleanName(42)).toBe('');
    expect(
      uniqueNames([
        { requested: 'Sam', id: 0 },
        { requested: 'sam', id: 1 },
      ]),
    ).toEqual(['Sam', 'sam (2)']);
    expect(uniqueNames([{ requested: '', id: 1 }])).toEqual(['Player 2']);
  });
});

describe('online table (in-memory transport)', () => {
  it('waiting room: one guest fills the table, a second is rejected as full', async () => {
    const t = await openTable(1, []);
    expect(t.host.statuses).toEqual(['waiting']);
    expect(t.host.seats()).toEqual([{ id: 0, name: 'Hosty', isHost: true, isAI: false, connected: true }]);
    expect(t.host.view()).toBeNull();
    expect(t.host.session.setupConfig).toEqual(STD);
    expect(t.host.session.start!()).toMatchObject({ ok: false });
    expect(await t.host.session.act({ type: 'revealReds' })).toMatchObject({ ok: false, code: 'NETWORK' });

    const g = await t.join('  hosty ');
    await flush();
    const expected: TableSeat[] = [
      { id: 0, name: 'Hosty', isHost: true, isAI: false, connected: true },
      { id: 1, name: 'hosty (2)', isHost: false, isAI: false, connected: true },
    ];
    expect(t.host.seats()).toEqual(expected);
    expect(g.seats()).toEqual(expected);
    expect(g.session.me).toBe(1);
    expect(g.statuses).toEqual(['waiting']);
    expect(g.session.start).toBeUndefined();
    expect(g.session.debugState).toBeUndefined();
    expect(g.session.setupConfig).toEqual(STD);
    expect(await g.session.act({ type: 'revealReds' })).toMatchObject({ ok: false, code: 'NETWORK' });

    await expect(t.join('Late')).rejects.toThrow(/full/);
    expect(t.host.seats()).toHaveLength(2);
  });

  it('a guest leaving the waiting room frees the seat', async () => {
    const t = await openTable(2, ['Ann']);
    t.guests[0].session.dispose();
    await flush();
    expect(t.host.seats()).toHaveLength(1);
    const bob = await t.join('Bob');
    expect(bob.session.me).toBe(1);
  });

  it('start(setup) validates and carries the setup to the guest; a full game stays private', async () => {
    const t = await openTable(3, ['Gus']);
    const [g] = t.guests;
    expect(t.host.session.start!({ blueMax: 12, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 1, drawn: 1 } })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/even/),
    });
    const hard = setupOf('hard');
    expect(t.host.session.start!(hard)).toEqual({ ok: true });
    await flush();
    expect(t.host.session.setupConfig).toEqual(hard);
    expect(g.session.setupConfig).toEqual(hard);
    expect(t.host.statuses).toEqual(['waiting', 'connected']);
    expect(g.statuses).toEqual(['waiting', 'connected']);
    const s0 = t.host.session.debugState!()!;
    expect(s0.seed).toBe(3);
    expect(s0.setup).toEqual(hard);
    expect(s0.players.map((p) => p.name)).toEqual(['Hosty', 'Gus']);
    expect(g.view()).toEqual(projectView(s0, 1));
    expect(t.host.session.start!()).toMatchObject({ ok: false, error: expect.stringMatching(/in progress/) });
    await expect(t.join('Late')).rejects.toThrow(/already started/);

    await playToEnd(t.host, [t.host, g]);
    await flush();
    const end = t.host.session.debugState!()!;
    expect(end.outcome).not.toBeNull();
    expect(g.view()).toEqual(projectView(end, 1));
    expect(g.view()!.final).toBeDefined();
    const views = t.inboxes[0].filter((m): m is Extract<NetMessage, { t: 'view' }> => m.t === 'view').map((m) => m.view);
    expect(views.length).toBeGreaterThan(5);
    for (const v of views) expectPrivateView(v);
    expect(new Set(t.inboxes[0].map((m) => m.t))).toEqual(new Set(['welcome', 'tableSize', 'setup', 'chatLog', 'seats', 'view', 'ack']));
  });

  it('views reach the guest before the ack of its action', async () => {
    const t = await openTable(4, ['Gus']);
    const g = t.guests[0];
    t.host.session.start!();
    await flush();
    const order: string[] = [];
    g.session.subscribe(() => order.push('view'));
    order.length = 0;
    await finishSetup(t.host, [t.host, g]);
    const s = t.host.session.debugState!()!;
    if (s.current !== 1) {
      expect(await t.host.session.act(decideAI(t.host.view()!, makeRng(1))!)).toEqual({ ok: true });
      await flush();
    }
    order.length = 0;
    const res = await g.session.act(decideAI(g.view()!, makeRng(2))!);
    order.push('ack');
    expect(res).toEqual({ ok: true });
    expect(order).toEqual(['view', 'ack']);
  });

  it('a guest cannot act for the host’s seat', async () => {
    const t = await openTable(5, []);
    const raw = t.listener.connect();
    disposers.push(() => raw.close());
    const inbox: NetMessage[] = [];
    raw.onMessage((m) => inbox.push(m));
    raw.send({ t: 'hello', name: 'Mallory' });
    await flush();
    expect(inbox[0]).toEqual({ t: 'welcome', me: 1 });
    // Start with the host as captain: setup begins on seat 0.
    let s = t.host.session.debugState!();
    expect(s).toBeNull();
    expect(t.host.session.start!()).toEqual({ ok: true });
    await flush();
    s = t.host.session.debugState!()!;
    const hostTurn = s.current === 0;
    const blue = (p: number) => {
      const st = s!.players[p].stands[0];
      return { stand: 0, slot: st.wires.findIndex((w) => w.color === 'blue') };
    };
    const before = JSON.stringify(t.host.session.debugState!());
    // Smuggled player ids in the envelope and the intent are ignored: the act is for seat 1.
    raw.send({ t: 'act', id: 7, intent: { type: 'setupInfo', wire: blue(0), player: 0 }, player: 0 } as unknown as NetMessage);
    raw.send({ t: 'act', id: 8, intent: { type: 'teleport' } } as unknown as NetMessage);
    raw.send({ t: 'act', id: 9, intent: null } as unknown as NetMessage);
    await flush();
    const acks = inbox.filter((m) => m.t === 'ack');
    expect(acks[1]).toEqual({ t: 'ack', id: 8, result: expect.objectContaining({ ok: false, code: 'NETWORK' }) });
    expect(acks[2]).toEqual({ t: 'ack', id: 9, result: expect.objectContaining({ ok: false, code: 'NETWORK' }) });
    if (hostTurn) {
      expect(acks[0]).toEqual({ t: 'ack', id: 7, result: expect.objectContaining({ ok: false, code: 'NOT_YOUR_TURN' }) });
      expect(JSON.stringify(t.host.session.debugState!())).toBe(before);
    } else {
      // Mallory's own turn: the token went on HER wire (seat 1), not the host's.
      expect(acks[0]).toEqual({ t: 'ack', id: 7, result: { ok: true } });
      expect(t.host.session.debugState!()!.infoTokens[0].at.player).toBe(1);
    }
  });

  it('acts and chat sent before hello are refused / ignored', async () => {
    const t = await openTable(6, ['Ann']);
    t.host.session.start!();
    const raw = t.listener.connect();
    disposers.push(() => raw.close());
    const inbox: NetMessage[] = [];
    raw.onMessage((m) => inbox.push(m));
    raw.send({ t: 'act', id: 1, intent: { type: 'revealReds' } });
    raw.send({ t: 'chat', text: 'spam' });
    await flush();
    expect(inbox).toEqual([{ t: 'ack', id: 1, result: expect.objectContaining({ ok: false, code: 'NETWORK' }) }]);
    expect(t.host.chat()).toEqual([]);
  });

  it('a pending choice addressed to the guest is answered by the guest, off-turn', async () => {
    // Find a seed whose deal lets the host scan two equal guest wires on its first play turn.
    for (let seed = 1; seed < 200; seed++) {
      const t = await openTable(seed, ['Gus']);
      const g = t.guests[0];
      t.host.session.start!();
      await flush();
      await finishSetup(t.host, [t.host, g]);
      let s = t.host.session.debugState!()!;
      const pair = s.current === 0 ? scannerPair(s, 0, 1) : null;
      if (!pair) {
        t.host.session.dispose();
        continue;
      }
      expect(await t.host.session.act({ type: 'dualCut', targets: pair.targets, value: pair.value })).toEqual({ ok: true });
      await flush();
      s = t.host.session.debugState!()!;
      expect(s.pending).toMatchObject({ kind: 'scannerCut', chooser: 1, actor: 0 });
      expect(g.view()!.pending).toEqual(s.pending);
      expect(await t.host.session.act({ type: 'choose', option: 0 })).toMatchObject({ ok: false, code: 'NOT_YOUR_TURN' });
      expect(await g.session.act({ type: 'choose', option: 1 })).toEqual({ ok: true });
      await flush();
      s = t.host.session.debugState!()!;
      expect(s.pending).toBeNull();
      const t1 = pair.targets[1];
      expect(s.players[1].stands[t1.stand].cut[t1.slot]).toBe(true);
      expect(s.current).toBe(1);
      return;
    }
    throw new Error('no suitable seed found');
  });

  it('equipment (v2): the guest uses an anytime card off-turn and answers a Wire Swap', async () => {
    const ANYTIME = new Set(['mismatchTag', 'matchTag', 'markerPen', 'fuseRewind', 'recharge', 'teamPing', 'wireSwap']);
    let offTurn = false;
    let swapped = false;
    for (let seed = 1; seed < 60 && !(offTurn && swapped); seed++) {
      const t = await openTable(seed, ['Gus']);
      const g = t.guests[0];
      const players = [t.host, g];
      t.host.session.start!();
      await flush();
      await finishSetup(t.host, players);
      const rands = players.map((_, i) => makeRng(seed * 10 + i));
      for (let step = 0; step < 300; step++) {
        let s = t.host.session.debugState!()!;
        if (s.phase === 'over') break;
        const actor = actorOf(s);
        if (!s.pending && !offTurn && actor === 0) {
          // The guest uses an anytime card while it is the host's turn.
          const use = legalIntents(s, 1).find((i) => i.type === 'useEquipment' && ANYTIME.has(i.use.id) && i.use.id !== 'wireSwap');
          if (use && use.type === 'useEquipment') {
            expect(await g.session.act(use)).toEqual({ ok: true });
            await flush();
            s = t.host.session.debugState!()!;
            expect(s.equipment!.find((c) => c.id === use.use.id)!.used).toBe(true);
            expect(s.current).toBe(0);
            expect(g.view()!.equipment!.find((c) => c.id === use.use.id)!.used).toBe(true);
            offTurn = true;
            continue;
          }
        }
        if (!s.pending && !swapped) {
          const swap = legalIntents(s, 0).find((i) => i.type === 'useEquipment' && i.use.id === 'wireSwap');
          if (swap) {
            expect(await t.host.session.act(swap)).toEqual({ ok: true });
            await flush();
            s = t.host.session.debugState!()!;
            expect(s.pending).toMatchObject({ kind: 'swapGive', chooser: 1, actor: 0 });
            expect(g.view()!.pending).toMatchObject({ kind: 'swapGive', chooser: 1 });
            expect(await t.host.session.act({ type: 'choose', option: 0 })).toMatchObject({ ok: false, code: 'NOT_YOUR_TURN' });
            const last = s.pending!.options.length - 1;
            expect(await g.session.act({ type: 'choose', option: last })).toEqual({ ok: true });
            await flush();
            s = t.host.session.debugState!()!;
            expect(s.pending).toBeNull();
            const entry = [...s.log].reverse().find((e) => e.type === 'equipment' && e.id === 'wireSwap');
            expect(entry).toMatchObject({ swap: expect.any(Object) });
            expectPrivateView(g.view()!);
            swapped = true;
            continue;
          }
        }
        const i = players.findIndex((p) => p.session.me === actor);
        const intent = decideAI(players[i].view()!, rands[i]);
        expect(intent).not.toBeNull();
        expect(await players[i].session.act(intent!)).toEqual({ ok: true });
        await flush();
      }
      t.host.session.dispose();
    }
    expect(offTurn).toBe(true);
    expect(swapped).toBe(true);
  });

  it('ownCut (ruling 20): the guest answers its own reveal choice; the host sees no positions', async () => {
    for (let seed = 1; seed < 40; seed++) {
      const t = await openTable(seed, ['Gus']);
      const g = t.guests[0];
      const players = [t.host, g];
      t.host.session.start!();
      await flush();
      await finishSetup(t.host, players);
      const rands = players.map((_, i) => makeRng(seed * 7 + i));
      for (let step = 0; step < 300; step++) {
        const s = t.host.session.debugState!()!;
        if (s.phase === 'over') break;
        if (s.pending?.kind === 'ownCut' && s.pending.chooser === 1) {
          expect(t.host.view()!.pending).toMatchObject({ kind: 'ownCut', chooser: 1, options: [] });
          expect(g.view()!.pending!.options).toEqual(s.pending.options);
          expect(await t.host.session.act({ type: 'choose', option: 0 })).toMatchObject({ ok: false, code: 'NOT_YOUR_TURN' });
          const last = s.pending.options.length - 1;
          const want = s.pending.options[last];
          expect(await g.session.act({ type: 'choose', option: last })).toEqual({ ok: true });
          await flush();
          const after = t.host.session.debugState!()!;
          expect(after.pending).toBeNull();
          expect(after.players[1].stands[want.stand].cut[want.slot]).toBe(true);
          return;
        }
        const i = players.findIndex((p) => p.session.me === actorOf(s));
        const intent = decideAI(players[i].view()!, rands[i]);
        expect(await players[i].session.act(intent!)).toEqual({ ok: true });
        await flush();
      }
      t.host.session.dispose();
    }
    throw new Error('no ownCut for the guest found');
  });

  it('chat: round trip, host-assigned ids/times, sanitized, history for a late joiner', async () => {
    const t = await openTable(7, []);
    t.host.session.sendChat('  first  ');
    t.host.session.sendChat('   ');
    const g = await t.join('Gus');
    await flush();
    expect(g.chat().map((m) => [m.id, m.from, m.name, m.text])).toEqual([[1, 0, 'Hosty', 'first']]);
    const before = Date.now();
    g.session.sendChat('hello\nhost ' + 'x'.repeat(500));
    await flush();
    const msgs = t.host.chat();
    expect(msgs).toHaveLength(2);
    expect(msgs[1]).toMatchObject({ id: 2, from: 1, name: 'Gus' });
    expect(msgs[1].text.startsWith('hello host x')).toBe(true);
    expect(msgs[1].text.length).toBe(MAX_CHAT_LENGTH);
    expect(msgs[1].at).toBeGreaterThanOrEqual(before - 1000);
    expect(g.chat()).toEqual(msgs);
    // A raw guest cannot spoof the sender or id.
    const raw = t.listener.connect();
    disposers.push(() => raw.close());
    raw.send({ t: 'chat', text: 'not seated' } as NetMessage);
    await flush();
    expect(t.host.chat()).toHaveLength(2);
    // Chat keeps working during and after a game.
    t.host.session.start!();
    t.host.session.sendChat('gl');
    await flush();
    expect(g.chat().map((m) => m.text)).toEqual(msgs.map((m) => m.text).concat('gl'));
  });

  it('play again: the captain passes to the next seat; start is refused mid-game', async () => {
    const t = await openTable(8, ['Gus']);
    const g = t.guests[0];
    t.host.session.start!();
    await flush();
    const first = t.host.session.debugState!()!;
    await playToEnd(t.host, [t.host, g]);
    for (let round = 0; round < 3; round++) {
      const prev = t.host.session.debugState!()!;
      expect(t.host.session.start!()).toEqual({ ok: true });
      await flush();
      const next = t.host.session.debugState!()!;
      expect(next.captain).toBe((prev.captain + 1) % 2);
      expect(next.current).toBe(next.captain);
      expect(next.phase).toBe('setup');
      expect(next.log).toEqual([]);
      expect(next.seed).not.toBe(prev.seed);
      expect(g.view()).toEqual(projectView(next, 1));
      expect(t.host.session.start!()).toMatchObject({ ok: false });
      await playToEnd(t.host, [t.host, g]);
    }
    expect(first.seed).toBe(8);
  });

  it('a guest dropping mid-game keeps its seat and can reclaim it by name', async () => {
    const t = await openTable(9, ['Ann']);
    t.host.session.start!();
    await flush();
    const ann = t.guests[0];
    ann.session.dispose();
    await flush();
    expect(t.host.seats()![1]).toMatchObject({ name: 'Ann', connected: false });
    expect(ann.statuses).toEqual(['waiting', 'connected', 'disconnected']);
    await expect(t.join('Stranger')).rejects.toThrow(/already started/);
    const again = await t.join(' ann ');
    await flush();
    expect(again.session.me).toBe(1);
    expect(again.view()).toEqual(projectView(t.host.session.debugState!()!, 1));
    expect(t.host.seats()!.every((s) => s.connected)).toBe(true);
  });

  it('between games a newcomer can take a dropped guest’s seat', async () => {
    const t = await openTable(10, ['Ann']);
    t.host.session.start!();
    await flush();
    await playToEnd(t.host, [t.host, t.guests[0]]);
    t.guests[0].session.dispose();
    await flush();
    expect(t.host.session.start!()).toMatchObject({ ok: false });
    const bob = await t.join('Bob');
    await flush();
    expect(bob.session.me).toBe(1);
    expect(t.host.seats()!.map((s) => s.name)).toEqual(['Hosty', 'Bob']);
    expect(t.host.session.start!()).toEqual({ ok: true });
    await flush();
    expect(bob.view()!.seats[1].name).toBe('Bob');
  });

  it('guests see disconnected and NETWORK errors once the host goes away', async () => {
    const t = await openTable(11, ['Ann']);
    t.host.session.start!();
    await flush();
    t.host.session.dispose();
    await flush();
    expect(t.guests[0].statuses).toEqual(['waiting', 'connected', 'disconnected']);
    expect(await t.guests[0].session.act({ type: 'revealReds' })).toMatchObject({ ok: false, code: 'NETWORK' });
    expect(await t.host.session.act({ type: 'revealReds' })).toMatchObject({ ok: false, code: 'NETWORK' });
    expect(t.host.session.start!()).toMatchObject({ ok: false });
  });
});

describe('startVsAI', () => {
  it('two seats, starts at once, and a full game finishes with aiDelayMs 0', async () => {
    const session = startVsAI({ setup: STD, seed: 31, name: 'Me', aiDelayMs: 0 });
    disposers.push(() => session.dispose());
    const t = track(session);
    expect(session.me).toBe(0);
    expect(t.statuses).toEqual(['connected']);
    expect(t.seats()).toEqual([
      { id: 0, name: 'Me', isHost: true, isAI: false, connected: true },
      { id: 1, name: AI_NAME, isHost: false, isAI: true, connected: true },
    ]);
    const s0 = session.debugState!()!;
    expect(s0.seed).toBe(31);
    expect(s0.setup).toEqual(STD);
    expect(session.start!()).toMatchObject({ ok: false });

    const rand = makeRng(99);
    const seen: PlayerView[] = [];
    session.subscribe((v) => seen.push(v));
    let inFlight = false;
    await waitFor(() => {
      const v = t.view()!;
      if (v.phase === 'over') return true;
      if (!inFlight) {
        const intent = decideAI(v, rand);
        if (intent) {
          inFlight = true;
          void session.act(intent).then((r) => {
            expect(r).toEqual({ ok: true });
            inFlight = false;
          });
        }
      }
      return false;
    }, 10000);
    await flush(5);
    const end = session.debugState!()!;
    expect(end.phase).toBe('over');
    expect(end.outcome).not.toBeNull();
    expect(t.view()).toEqual(projectView(end, 0));
    for (const v of seen) expectPrivateView(v);
    // The AI took real turns.
    expect(end.log.some((e) => 'player' in e && e.player === 1)).toBe(true);

    // Play again: the captain moves on and the AI keeps playing.
    expect(session.start!()).toEqual({ ok: true });
    const again = session.debugState!()!;
    expect(again.captain).toBe((end.captain + 1) % 2);
    expect(again.seed).not.toBe(31);
  });

  it('the AI answers a pending choice addressed to it', async () => {
    for (let seed = 1; seed < 300; seed++) {
      const session = startVsAI({ setup: STD, seed, aiDelayMs: 0 });
      const t = track(session);
      await finishSetup({ session } as Tracked, [t]);
      await waitFor(() => session.debugState!()!.phase === 'play' && session.debugState!()!.current === 0);
      const s = session.debugState!()!;
      const pair = scannerPair(s, 0, 1);
      if (!pair) {
        session.dispose();
        continue;
      }
      disposers.push(() => session.dispose());
      expect(await session.act({ type: 'dualCut', targets: pair.targets, value: pair.value })).toEqual({ ok: true });
      expect(session.debugState!()!.pending).toMatchObject({ kind: 'scannerCut', chooser: 1 });
      await waitFor(() => session.debugState!()!.pending?.kind !== 'scannerCut');
      // Ruling 20: with 2+ matching wires of mine, I then pick which one to reveal.
      if (session.debugState!()!.pending) {
        expect(session.debugState!()!.pending).toMatchObject({ kind: 'ownCut', chooser: 0, actor: 0 });
        expect(await session.act({ type: 'choose', option: 0 })).toEqual({ ok: true });
      }
      const after = session.debugState!()!;
      const cut = pair.targets.filter((r) => after.players[1].stands[r.stand].cut[r.slot]);
      expect(cut).toHaveLength(1);
      expect(wireValue(after.players[1].stands[cut[0].stand].wires[cut[0].slot])).toBe(pair.value);
      return;
    }
    throw new Error('no suitable seed found');
  });

  it('the AI answers a Wire Swap addressed to it (v2)', async () => {
    for (let seed = 1; seed < 200; seed++) {
      const session = startVsAI({ setup: STD, seed, aiDelayMs: 0 });
      disposers.push(() => session.dispose());
      const t = track(session);
      await finishSetup({ session } as Tracked, [t]);
      const rand = makeRng(seed);
      for (let step = 0; step < 300; step++) {
        await waitFor(() => {
          const s = session.debugState!()!;
          return s.phase === 'over' || actorOf(s) === 0;
        });
        const s = session.debugState!()!;
        if (s.phase === 'over') break;
        const swap = s.pending ? undefined : legalIntents(s, 0).find((i) => i.type === 'useEquipment' && i.use.id === 'wireSwap');
        if (swap) {
          expect(await session.act(swap)).toEqual({ ok: true });
          expect(session.debugState!()!.pending).toMatchObject({ kind: 'swapGive', chooser: 1 });
          await waitFor(() => session.debugState!()!.pending === null);
          const entry = [...session.debugState!()!.log].reverse().find((e) => e.type === 'equipment' && e.id === 'wireSwap');
          expect(entry).toMatchObject({ swap: expect.any(Object) });
          return;
        }
        expect(await session.act(decideAI(t.view()!, rand)!)).toEqual({ ok: true });
      }
      session.dispose();
    }
    throw new Error('no suitable seed found');
  });

  it('the AI answers its own ownCut (ruling 20), with the positions hidden from the human', async () => {
    for (let seed = 1; seed < 40; seed++) {
      const session = startVsAI({ setup: STD, seed, aiDelayMs: 0 });
      disposers.push(() => session.dispose());
      const t = track(session);
      const seen: PlayerView[] = [];
      session.subscribe((v) => seen.push(v));
      await finishSetup({ session } as Tracked, [t]);
      const rand = makeRng(seed);
      for (let step = 0; step < 300 && !seen.some((v) => v.pending?.kind === 'ownCut' && v.pending.chooser === 1); step++) {
        await waitFor(() => {
          const s = session.debugState!()!;
          return s.phase === 'over' || actorOf(s) === 0;
        });
        if (session.debugState!()!.phase === 'over') break;
        expect(await session.act(decideAI(t.view()!, rand)!)).toEqual({ ok: true });
      }
      const asked = seen.find((v) => v.pending?.kind === 'ownCut' && v.pending.chooser === 1);
      if (!asked) {
        session.dispose();
        continue;
      }
      expect(asked.pending!.options).toEqual([]);
      await waitFor(() => {
        const s = session.debugState!()!;
        return s.phase === 'over' || !(s.pending?.kind === 'ownCut' && s.pending.chooser === 1);
      });
      return;
    }
    throw new Error('no ownCut for the AI found');
  });

  it('chat just echoes locally', () => {
    const session = startVsAI({ setup: STD, seed: 3, aiDelayMs: 0 });
    disposers.push(() => session.dispose());
    const t = track(session);
    session.sendChat(' hi bot ');
    expect(t.chat()).toEqual([{ id: 1, from: 0, name: 'You', text: 'hi bot', at: expect.any(Number) }]);
  });

  it('is reproducible from the seed (deal and AI moves)', async () => {
    const run = async (): Promise<string> => {
      const session = startVsAI({ setup: STD, seed: 1234, aiDelayMs: 0 });
      const t = track(session);
      // Let the AI place its token / play until it is the human's move.
      await waitFor(() => {
        const s = session.debugState!()!;
        return actorOf(s) === 0 || s.phase === 'over';
      });
      await flush(5);
      const s = JSON.stringify(session.debugState!());
      expect(t.view()).not.toBeNull();
      session.dispose();
      return s;
    };
    expect(await run()).toBe(await run());
  });

  it('dispose stops the AI', async () => {
    // Find a seed where the AI is captain (it moves first).
    for (let seed = 1; ; seed++) {
      const session = startVsAI({ setup: STD, seed, aiDelayMs: 0 });
      if (session.debugState!()!.captain !== 1) {
        session.dispose();
        continue;
      }
      session.dispose();
      await flush(20);
      expect(session.debugState!()!.log).toEqual([]);
      expect(await session.act({ type: 'revealReds' })).toMatchObject({ ok: false, code: 'NETWORK' });
      return;
    }
  });

  it('rejects an invalid setup', () => {
    expect(() => startVsAI({ setup: { blueMax: 0, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } } })).toThrow();
  });
});

describe('transports', () => {
  it('memory pair delivers in order, buffers until subscribed, and closes both ends', async () => {
    const [a, b] = createMemoryPair();
    a.send({ t: 'hello', name: 'x' });
    a.send({ t: 'chat', text: 'y' });
    await flush();
    const got: NetMessage[] = [];
    b.onMessage((m) => got.push(m));
    expect(got.map((m) => m.t)).toEqual(['hello', 'chat']);
    let closed = 0;
    b.onClose(() => closed++);
    a.close();
    await flush();
    expect(a.closed && b.closed).toBe(true);
    expect(closed).toBe(1);
  });

  it('heartbeat closes a silent link and keeps a live one open', async () => {
    const [a, b]: MemoryEnd[] = createMemoryPair();
    const hb = withHeartbeat(a, { intervalMs: 5, timeoutMs: 40 });
    let closed = false;
    hb.onClose(() => (closed = true));
    b.onMessage(() => {});
    await waitFor(() => closed, 2000);
    expect(b.closed).toBe(true);

    const [c, d] = createMemoryPair();
    const hc = withHeartbeat(c, { intervalMs: 5, timeoutMs: 40 });
    const hd = withHeartbeat(d, { intervalMs: 5, timeoutMs: 40 });
    const got: NetMessage[] = [];
    hd.onMessage((m) => got.push(m));
    hc.send({ t: 'hello', name: 'n' });
    await flush(100);
    expect(hc.closed || hd.closed).toBe(false);
    expect(got).toEqual([{ t: 'hello', name: 'n' }]);
    hc.close();
    await flush();
    expect(hd.closed).toBe(true);
  });
});

describe('BroadcastChannel sessions', () => {
  it('hostOnline + joinOnline: waiting room, chat, start, a move, leave', async () => {
    const { code, session: hostSession } = await hostOnline({ name: 'Bea', setup: setupOf('training'), kind: 'broadcast', seed: 5 });
    disposers.push(() => hostSession.dispose());
    expect(isValidCode(code)).toBe(true);
    const host = track(hostSession);
    const guestSession = await joinOnline({ code: code.toLowerCase(), name: 'Gus', kind: 'broadcast' });
    disposers.push(() => guestSession.dispose());
    const guest = track(guestSession);
    expect(guestSession.me).toBe(1);
    await waitFor(() => host.seats()!.length === 2);
    await waitFor(() => guest.seats()?.length === 2);
    expect(guest.seats()!.map((s) => s.name)).toEqual(['Bea', 'Gus']);
    await waitFor(() => guestSession.setupConfig.blueMax === 6);

    guestSession.sendChat('ready?');
    await waitFor(() => host.chat().length === 1);
    expect(host.chat()[0]).toMatchObject({ from: 1, name: 'Gus', text: 'ready?' });

    expect(hostSession.start!()).toEqual({ ok: true });
    await waitFor(() => guest.view() !== null);
    expect(guest.statuses).toEqual(['waiting', 'connected']);
    const s = hostSession.debugState!()!;
    const players = [host, guest];
    const actor = players[s.current];
    expect(await actor.session.act(decideAI(actor.view()!, makeRng(1))!)).toEqual({ ok: true });
    await waitFor(() => guest.view()!.log.length === 1);

    guestSession.dispose();
    await waitFor(() => host.seats()![1].connected === false);
  });

  it('joinOnline rejects an invalid code; a guest with no host times out', async () => {
    await expect(joinOnline({ code: 'NOPE', name: 'x', kind: 'broadcast' })).rejects.toThrow(/valid table code/);
    const { broadcastConnect } = await import('../../src/net/broadcast');
    const t: Transport = broadcastConnect('ZZZZZ');
    await expect(joinWithTransport(t, { name: 'x', joinTimeoutMs: 100 })).rejects.toThrow(/Timed out/);
    expect(t.closed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// v4: 2–5 seat tables
// ---------------------------------------------------------------------------

/**
 * Drives the human sessions with decideAI until the host's game is over; AI seats
 * (no session in `humans`) play by themselves on the host.
 */
async function playHumansToEnd(host: Tracked, humans: Tracked[], seed: number): Promise<void> {
  const rands = humans.map((_, i) => makeRng(seed * 31 + i));
  for (let step = 0; step < 5000 && host.session.debugState!()!.phase !== 'over'; step++) {
    const actor = actorOf(host.session.debugState!()!);
    const i = humans.findIndex((p) => p.session.me === actor);
    if (i < 0 || humans[i].view()?.turn !== host.session.debugState!()!.turn) {
      await flush(1);
      continue;
    }
    const view = humans[i].view()!;
    expectPrivateView(view);
    const intent = decideAI(view, rands[i]);
    expect(intent).not.toBeNull();
    expect(await humans[i].session.act(intent!)).toEqual({ ok: true });
    await flush();
  }
  expect(host.session.debugState!()!.phase).toBe('over');
}

describe('v4 tables of 2–5 seats', () => {
  it('protocol: table sizes and seat lists from the host are sanitized', () => {
    expect([2, 3, 4, 5].map(sanitizeTableSize)).toEqual([2, 3, 4, 5]);
    for (const bad of [1, 6, 2.5, '3', null, NaN]) expect(sanitizeTableSize(bad)).toBeNull();
    expect(sanitizeSeats('x')).toBeNull();
    expect(
      sanitizeSeats([
        { id: 2, name: 'AI\u00002', isHost: 0, isAI: true, connected: true, extra: 1 },
        { id: 0, name: 'Hosty', isHost: true, isAI: false, connected: true },
        { id: 2, name: 'dupe' },
        { id: 7, name: 'far' },
        { id: 1.5 },
        null,
        { id: 1, name: 'x'.repeat(99) },
      ]),
    ).toEqual([
      { id: 0, name: 'Hosty', isHost: true, isAI: false, connected: true },
      { id: 1, name: 'x'.repeat(MAX_NAME_LENGTH), isHost: false, isAI: false, connected: false },
      { id: 2, name: 'AI 2', isHost: false, isAI: true, connected: true },
    ]);
  });

  it('a guest ignores a malformed table size or seat id from the host', async () => {
    const [guestEnd, hostEnd] = createMemoryPair();
    hostEnd.onMessage((m) => {
      if ((m as { t: string }).t !== 'hello') return;
      hostEnd.send({ t: 'welcome', me: 9 } as unknown as NetMessage);
      hostEnd.send({ t: 'welcome', me: 2 });
      hostEnd.send({ t: 'tableSize', size: 4 });
      hostEnd.send({ t: 'tableSize', size: 99 });
      hostEnd.send({ t: 'seats', seats: [{ id: 0, name: 'H', isHost: true, isAI: false, connected: true }] });
    });
    const g = await joinWithTransport(guestEnd, { name: 'G' });
    disposers.push(() => g.dispose());
    await flush();
    expect(g.me).toBe(2);
    expect(g.tableSize).toBe(4);
    const sizes: number[] = [];
    g.onTableSize!((n) => sizes.push(n));
    expect(sizes).toEqual([4]);
  });

  it('seats: lowest open seat, AI seats, resizing, full tables and start rules', async () => {
    const t = await openTable(5, [], STD, 'Hosty', { players: 3, aiDelayMs: 0 });
    const h = t.host.session;
    const sizes: number[] = [];
    h.onTableSize!((n) => sizes.push(n));
    expect(h.tableSize).toBe(3);

    const ann = await t.join('Ann');
    expect(ann.session.me).toBe(1);
    expect(ann.session.tableSize).toBe(3);
    const annSizes: number[] = [];
    ann.session.onTableSize!((n) => annSizes.push(n));

    // setSeatAI rules.
    expect(h.setSeatAI!(0, true)).toMatchObject({ ok: false });
    expect(h.setSeatAI!(1, true)).toMatchObject({ ok: false });
    expect(h.setSeatAI!(1, false)).toMatchObject({ ok: false });
    expect(h.setSeatAI!(3, true)).toMatchObject({ ok: false });
    expect(h.setSeatAI!(-1 as PlayerId, true)).toMatchObject({ ok: false });
    expect(h.setSeatAI!(2, true)).toEqual({ ok: true });
    await flush();
    expect(ann.seats()!.map((s) => [s.id, s.name, s.isAI])).toEqual([
      [0, 'Hosty', false],
      [1, 'Ann', false],
      [2, 'AI 2', true],
    ]);
    await expect(t.join('Bob')).rejects.toThrow(/full/);

    // Removing the AI opens the seat; a newcomer takes the lowest open seat.
    expect(h.setSeatAI!(2, false)).toEqual({ ok: true });
    const bob = await t.join('Bob');
    expect(bob.session.me).toBe(2);
    ann.session.dispose();
    await flush();
    const cat = await t.join('Cat');
    expect(cat.session.me).toBe(1);

    // Resizing never drops a seated human.
    expect(h.setTableSize!(2)).toMatchObject({ ok: false });
    for (const bad of [1, 6, 3.5]) expect(h.setTableSize!(bad)).toMatchObject({ ok: false });
    expect(h.setTableSize!(4)).toEqual({ ok: true });
    await flush();
    expect(sizes).toEqual([3, 4]);
    expect(cat.session.tableSize).toBe(4);
    expect(h.start!()).toMatchObject({ ok: false, error: expect.stringMatching(/4 seats/) });
    expect(h.setSeatAI!(3, true)).toEqual({ ok: true });
    expect(h.setTableSize!(3)).toEqual({ ok: true }); // the AI above the new size goes
    expect(t.host.seats()!.map((s) => s.id)).toEqual([0, 1, 2]);
    expect(h.setTableSize!(4)).toEqual({ ok: true });
    expect(h.setSeatAI!(3, true)).toEqual({ ok: true });
    expect(t.host.seats()!.find((s) => s.id === 3)).toMatchObject({ name: 'AI 3', isAI: true, connected: true });

    expect(h.start!()).toEqual({ ok: true });
    await flush();
    const s = h.debugState!()!;
    expect(s.players.map((p) => p.name)).toEqual(['Hosty', 'Cat', 'Bob', 'AI 3']);
    expect(s.players.map((p) => p.stands.length)).toEqual([1, 1, 1, 1]);
    expect(cat.view()!.me).toBe(1);
    expect(bob.view()!.me).toBe(2);
    // Nothing changes during a game; nobody new can join.
    expect(h.setSeatAI!(3, false)).toMatchObject({ ok: false });
    expect(h.setTableSize!(5)).toMatchObject({ ok: false });
    await expect(t.join('Dan')).rejects.toThrow(/started/);
  });

  it('online: host + 2 guests + 1 AI seat play a 4-seat game to the end, then play again', async () => {
    const errors = vi.spyOn(console, 'error');
    const t = await openTable(8, ['Ann', 'Bob'], STD, 'Hosty', { players: 4, aiDelayMs: 0 });
    expect(t.host.session.setSeatAI!(3, true)).toEqual({ ok: true });
    expect(t.host.session.start!()).toEqual({ ok: true });
    await flush();
    const humans = [t.host, ...t.guests];
    await playHumansToEnd(t.host, humans, 8);
    const end = t.host.session.debugState!()!;
    expect(end.players).toHaveLength(4);
    expect(end.log.some((e) => 'player' in e && e.player === 3)).toBe(true);
    for (const g of t.guests) expect(g.view()!.phase).toBe('over');
    expect(t.host.session.start!()).toEqual({ ok: true });
    expect(t.host.session.debugState!()!.captain).toBe((end.captain + 1) % 4);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('vs-AI with 4 seats: AI 1–3 play in turn order (aiDelayMs 0) and the game ends', async () => {
    const errors = vi.spyOn(console, 'error');
    const session = startVsAI({ setup: STD, players: 4, seed: 12, aiDelayMs: 0 });
    disposers.push(() => session.dispose());
    const t = track(session);
    expect(session.tableSize).toBe(4);
    expect(t.seats()!.map((s) => [s.name, s.isAI])).toEqual([
      ['You', false],
      ['AI 1', true],
      ['AI 2', true],
      ['AI 3', true],
    ]);
    // Every logged move was made by the seat whose move it was.
    const moves: { by: PlayerId; due: PlayerId }[] = [];
    let prev = session.debugState!()!;
    session.subscribe(() => {
      const s = session.debugState!()!;
      const e = s.log.at(-1);
      if (s.log.length > prev.log.length && e && 'player' in e && e.type !== 'equipment') moves.push({ by: e.player, due: actorOf(prev) });
      prev = s;
    });
    await playHumansToEnd({ session } as Tracked, [t], 12);
    expect(moves.length).toBeGreaterThan(10);
    for (const m of moves) expect(m.by).toBe(m.due);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('vs-AI table sizes 2–5: seat names, stand split and limits', () => {
    for (const players of [2, 3, 4, 5]) {
      const session = startVsAI({ setup: STD, players, seed: 3, aiDelayMs: 60000 });
      const s = session.debugState!()!;
      expect(s.players).toHaveLength(players);
      expect(s.players[1].name).toBe(players === 2 ? AI_NAME : 'AI 1');
      expect(s.equipment).toHaveLength(players);
      expect(projectView(s, 0).mistakeLimit).toBe(players);
      session.dispose();
    }
    expect(() => startVsAI({ setup: STD, players: 6 })).toThrow();
  });

  it('play again at 3 seats passes the captain clockwise', async () => {
    const session = startVsAI({ setup: setupOf('training'), players: 3, seed: 4, aiDelayMs: 0 });
    disposers.push(() => session.dispose());
    const t = track(session);
    const captains: PlayerId[] = [];
    for (let game = 0; game < 4; game++) {
      captains.push(session.debugState!()!.captain);
      await playHumansToEnd({ session } as Tracked, [t], 40 + game);
      expect(session.start!()).toEqual({ ok: true });
    }
    for (let i = 1; i < captains.length; i++) expect(captains[i]).toBe((captains[i - 1] + 1) % 3);
  });

  it('a dropped guest at a 3-seat table keeps the seat and rejoins by name', async () => {
    const t = await openTable(6, ['Ann', 'Bob'], setupOf('training'), 'Hosty', { players: 3 });
    expect(t.host.session.start!()).toEqual({ ok: true });
    await flush();
    t.guests[0].session.dispose();
    await flush();
    expect(t.host.seats()!.find((s) => s.id === 1)).toMatchObject({ name: 'Ann', connected: false });
    await expect(t.join('Zed')).rejects.toThrow(/started/);
    const back = await t.join('ann');
    expect(back.session.me).toBe(1);
    await flush();
    expect(back.view()!.me).toBe(1);
    expect(t.host.seats()!.find((s) => s.id === 1)).toMatchObject({ connected: true });
  });
});
