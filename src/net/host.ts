/**
 * Authoritative host side.
 *
 * GameHost  – owns the GameState and pushes a fresh projectView to every
 *             subscribed seat whenever the state changes. Views are delivered
 *             synchronously inside act(), so a remote guest always receives
 *             the new view before the ack for its action.
 * TableHost – the table around it: 2..5 seats (host, remote guests, AI), the
 *             waiting room, table size and AI seats, the setup config, start /
 *             play again (captain rotation), chat, names, disconnects and rejoins.
 * attachAISeat – drives one seat with decideAI from that seat's view only.
 */
import { decideAI } from '../engine/ai';
import { applyAction, cloneState, createGame, intentToAction } from '../engine/game';
import { makeRng } from '../engine/rng';
import { cloneSetup, validateSetup } from '../engine/setup';
import { projectView } from '../engine/view';
import {
  MAX_NAME_LENGTH,
  MAX_PLAYERS,
  MIN_PLAYERS,
  SESSION_PLAYERS,
  type ChatMessage,
  type CreateGameOptions,
  type GameState,
  type Intent,
  type PlayerId,
  type PlayerView,
  type SessionStatus,
  type SetupConfig,
  type StartResult,
  type TableResult,
  type TableSeat,
} from '../engine/types';
import { CHAT_HISTORY_LIMIT, networkError, sanitizeChat, sanitizeIntent, type ActResult, type NetMessage, type RejectReason } from './protocol';
import type { Transport } from './transport';


// ---------------------------------------------------------------------------
// GameHost
// ---------------------------------------------------------------------------

export class GameHost {
  private state: GameState | null = null;
  private viewSubs = new Map<PlayerId, Set<(v: PlayerView) => void>>();

  get started(): boolean {
    return this.state !== null;
  }

  get phase(): GameState['phase'] | null {
    return this.state?.phase ?? null;
  }

  /** True while a game is running (started and not over). */
  get inProgress(): boolean {
    return this.state !== null && this.state.phase !== 'over';
  }

  get captain(): PlayerId | null {
    return this.state?.captain ?? null;
  }

  /** Deep copy of the authoritative state (debug/testing only). */
  debugState(): GameState | null {
    return this.state ? cloneState(this.state) : null;
  }

  /** Creates a (new) game and broadcasts the first views. */
  start(opts: CreateGameOptions): void {
    this.state = createGame(opts);
    this.broadcast();
  }

  /** The seat's view, or null if there is no game or the seat is not in it. */
  view(player: PlayerId): PlayerView | null {
    return this.state && player < this.state.players.length ? projectView(this.state, player) : null;
  }

  /** Subscribes to one seat's views; fires immediately if a game is running. */
  subscribe(player: PlayerId, cb: (v: PlayerView) => void): () => void {
    let set = this.viewSubs.get(player);
    if (!set) this.viewSubs.set(player, (set = new Set()));
    set.add(cb);
    const v = this.view(player);
    if (v) cb(v);
    return () => set!.delete(cb);
  }

  /** Applies an (untrusted) intent for `player`. On success every seat gets its new view before this returns. */
  act(player: PlayerId, rawIntent: unknown): ActResult {
    if (!this.state) return networkError('The game has not started yet.');
    const intent = sanitizeIntent(rawIntent);
    if (!intent) return networkError('Malformed intent.');
    const res = applyAction(this.state, intentToAction(intent, player));
    if (!res.ok) return { ok: false, code: res.code, error: res.error };
    this.state = res.state;
    this.broadcast();
    return { ok: true };
  }

  private broadcast(): void {
    for (const [player, subs] of this.viewSubs) {
      const v = this.view(player);
      if (!v) continue;
      for (const cb of [...subs]) {
        try {
          cb(v);
        } catch (err) {
          console.error('[short-fuse] seat callback failed', err);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// AI seat
// ---------------------------------------------------------------------------

export interface AISeatOptions {
  /** Delay before the AI acts after a view change (ms, default 700). */
  delayMs?: number;
  rand: () => number;
}

/**
 * Drives `player` with decideAI. After every view change the AI re-evaluates
 * (after `delayMs`): on its own turn and whenever a pending choice is
 * addressed to it. Only the seat's PlayerView is given to the AI.
 */
export function attachAISeat(host: GameHost, player: PlayerId, opts: AISeatOptions): () => void {
  const delay = Math.max(0, opts.delayMs ?? 700);
  let latest: PlayerView | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const run = (): void => {
    timer = null;
    if (stopped || !latest) return;
    const intent: Intent | null = decideAI(latest, opts.rand);
    if (!intent) return;
    const res = host.act(player, intent);
    // A rejected AI intent would be a bug; don't spin on it.
    if (!res.ok) console.error('[short-fuse] AI intent rejected', intent, res);
  };

  const unsub = host.subscribe(player, (view) => {
    latest = view;
    if (timer) clearTimeout(timer);
    timer = null;
    if (stopped || view.phase === 'over') return;
    const mine = view.pending ? view.pending.chooser === player : view.current === player;
    if (mine) timer = setTimeout(run, delay);
  });

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    unsub();
  };
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** Trims, collapses whitespace and caps at MAX_NAME_LENGTH. Non-strings become ''. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH).trim();
}

/**
 * Display names for seats given in priority order (earlier keeps its name):
 * empty → "Player <seat+1>", duplicates (case-insensitive) → "Sam (2)", "Sam (3)",
 * always within MAX_NAME_LENGTH.
 */
export function uniqueNames(entries: { requested: string; id: PlayerId }[]): string[] {
  const taken = new Set<string>();
  return entries.map(({ requested, id }) => {
    const base = requested || `Player ${id + 1}`;
    let name = base;
    for (let k = 2; taken.has(name.toLowerCase()); k++) {
      const suffix = ` (${k})`;
      name = base.slice(0, MAX_NAME_LENGTH - suffix.length).trimEnd() + suffix;
    }
    taken.add(name.toLowerCase());
    return name;
  });
}

// ---------------------------------------------------------------------------
// TableHost
// ---------------------------------------------------------------------------

interface SeatRec {
  id: PlayerId;
  kind: 'host' | 'remote' | 'ai';
  /** Cleaned name as asked for (before defaults/dedupe); used to match rejoins. */
  requested: string;
  name: string;
  connected: boolean;
  /** Join order: earlier seats keep their name when names clash. */
  order: number;
  transport: Transport | null;
  ai?: { rand: () => number; delayMs?: number };
  /** Stops this seat's view feed (remote) or AI driver. */
  detachFeed: (() => void) | null;
}

export interface TableHostOptions {
  hostName: string;
  setup: SetupConfig;
  /** Fixed seed for the first game; restarts derive further seeds from it. Random if omitted. */
  seed?: number;
  /** Number of seats, MIN_PLAYERS..MAX_PLAYERS (default SESSION_PLAYERS). */
  tableSize?: number;
  /** Delay before each AI move, in ms (default 700). */
  aiDelayMs?: number;
}

/** AI seat names: "AI Partner" at a 2-seat table, else "AI <seat>". */
export const AI_PARTNER_NAME = 'AI Partner';
export function aiSeatName(seat: PlayerId, tableSize: number): string {
  return tableSize === 2 ? AI_PARTNER_NAME : `AI ${seat}`;
}

function isTableSize(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_PLAYERS && n <= MAX_PLAYERS;
}

/**
 * A table hosted in this page with `tableSize` seats (ids 0..size-1). Seat 0
 * is the local host player and is never AI.
 * - Waiting room: a guest takes the lowest open seat ('full' if none); leaving
 *   frees it. The host may resize the table and put AI in open seats or take
 *   them out again (never while a game runs, never dropping a seated human).
 * - start(setup?): needs every seat filled and every human connected; deals a
 *   new game with the seat ids as player ids. The first captain is random
 *   (from the seed); play again passes the captain to the next seat clockwise.
 * - While a game runs nobody new can join ('started'); a dropped guest keeps
 *   its seat (connected:false) and can reclaim it with a hello under the same
 *   name. Between games a newcomer may take a dropped guest's seat.
 */
export class TableHost {
  readonly game = new GameHost();
  private seats: SeatRec[] = [];
  private seatSubs = new Set<(seats: TableSeat[]) => void>();
  private statusSubs = new Set<(s: SessionStatus) => void>();
  private chatSubs = new Set<(messages: ChatMessage[]) => void>();
  private chat: ChatMessage[] = [];
  private nextChatId = 1;
  private links = new Set<Transport>();
  private status: SessionStatus = 'waiting';
  private nextOrder = 0;
  private gamesStarted = 0;
  private setup: SetupConfig;
  private size: number;
  private sizeSubs = new Set<(size: number) => void>();
  private readonly aiDelayMs: number;
  private readonly seedRng: (() => number) | null;
  private readonly firstSeed: number | undefined;

  constructor(opts: TableHostOptions) {
    const problem = validateSetup(opts.setup);
    if (problem) throw new RangeError(`Invalid setup: ${problem}`);
    const size = opts.tableSize ?? SESSION_PLAYERS;
    if (!isTableSize(size)) throw new RangeError(`A table has ${MIN_PLAYERS}–${MAX_PLAYERS} seats.`);
    this.size = size;
    this.aiDelayMs = Math.max(0, opts.aiDelayMs ?? 700);
    this.setup = cloneSetup(opts.setup);
    this.firstSeed = opts.seed;
    // Restart seeds are derived from a given seed so seeded tables replay identically.
    this.seedRng = opts.seed === undefined ? null : makeRng(opts.seed ^ 0x2545f491);
    this.seats.push(this.newSeat(0, 'host', cleanName(opts.hostName)));
    this.renameAll();
  }

  // ----- observation -------------------------------------------------------

  get setupConfig(): SetupConfig {
    return cloneSetup(this.setup);
  }

  get tableSize(): number {
    return this.size;
  }

  onTableSize(cb: (size: number) => void): () => void {
    this.sizeSubs.add(cb);
    cb(this.size);
    return () => this.sizeSubs.delete(cb);
  }

  tableSeats(): TableSeat[] {
    return this.seats.map((s) => ({
      id: s.id,
      name: s.name,
      isHost: s.kind === 'host',
      isAI: s.kind === 'ai',
      connected: s.connected,
    }));
  }

  onSeats(cb: (seats: TableSeat[]) => void): () => void {
    this.seatSubs.add(cb);
    cb(this.tableSeats());
    return () => this.seatSubs.delete(cb);
  }

  onStatus(cb: (s: SessionStatus) => void): () => void {
    this.statusSubs.add(cb);
    cb(this.status);
    return () => this.statusSubs.delete(cb);
  }

  /** Fires immediately with the history, then with the full history after each new message. */
  onChat(cb: (messages: ChatMessage[]) => void): () => void {
    this.chatSubs.add(cb);
    cb(this.chatHistory());
    return () => this.chatSubs.delete(cb);
  }

  chatHistory(): ChatMessage[] {
    return this.chat.map((m) => ({ ...m }));
  }

  // ----- chat --------------------------------------------------------------

  /** Posts a chat line from a seat (text is untrusted). Returns the stored message, or null if rejected. */
  postChat(from: PlayerId, raw: unknown): ChatMessage | null {
    const seat = this.seats.find((s) => s.id === from);
    const text = sanitizeChat(raw);
    if (!seat || text === null) return null;
    const msg: ChatMessage = { id: this.nextChatId++, from, name: seat.name, text, at: Date.now() };
    this.chat.push(msg);
    if (this.chat.length > CHAT_HISTORY_LIMIT) this.chat.splice(0, this.chat.length - CHAT_HISTORY_LIMIT);
    for (const s of this.seats) if (s.connected) s.transport?.send({ t: 'chatLog', messages: [{ ...msg }], replace: false });
    const history = this.chatHistory();
    for (const cb of [...this.chatSubs]) cb(history);
    return { ...msg };
  }

  // ----- seats -------------------------------------------------------------

  /**
   * Host only, never while a game runs. Resizes the table; AI seats and dropped
   * guests above the new size are removed, a connected guest there refuses it.
   */
  setTableSize(raw: unknown): TableResult {
    if (this.game.inProgress) return { ok: false, error: 'The table size can only change between games.' };
    if (!isTableSize(raw)) return { ok: false, error: `A table has ${MIN_PLAYERS}–${MAX_PLAYERS} seats.` };
    const size = raw;
    if (this.seats.some((s) => s.id >= size && s.kind !== 'ai' && s.connected)) {
      return { ok: false, error: 'A player is sitting in a seat that would be removed.' };
    }
    for (const s of this.seats.filter((x) => x.id >= size)) this.unseat(s);
    if (size !== this.size) {
      this.size = size;
      for (const s of this.seats) s.transport?.send({ t: 'tableSize', size });
      for (const cb of [...this.sizeSubs]) cb(size);
    }
    this.renameAll();
    this.emitSeats();
    return { ok: true };
  }

  /**
   * Host only, never while a game runs. ai = true puts an AI in an open seat
   * (a dropped guest's seat counts as open between games); ai = false takes an
   * AI out. Seat 0 (the host) is never AI.
   */
  setSeatAI(rawSeat: unknown, ai: unknown, rand?: () => number): TableResult {
    if (this.game.inProgress) return { ok: false, error: 'Seats can only change between games.' };
    const seat = rawSeat;
    if (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 0 || seat >= this.size) return { ok: false, error: 'No such seat.' };
    if (seat === 0) return { ok: false, error: 'The host’s seat cannot be an AI.' };
    const rec = this.seats.find((s) => s.id === seat);
    if (ai === true) {
      if (rec?.kind === 'ai') return { ok: true };
      if (rec && rec.connected) return { ok: false, error: 'That seat is taken.' };
      if (rec) this.unseat(rec);
      const fresh = this.newSeat(seat as PlayerId, 'ai', '');
      fresh.ai = { rand: rand ?? this.aiRand(seat as PlayerId), delayMs: this.aiDelayMs };
      this.insert(fresh);
      return { ok: true };
    }
    if (ai === false) {
      if (!rec) return { ok: true };
      if (rec.kind !== 'ai') return { ok: false, error: 'Only an AI can be removed from a seat.' };
      this.unseat(rec);
      this.renameAll();
      this.emitSeats();
      return { ok: true };
    }
    return { ok: false, error: 'Say whether the seat should be an AI.' };
  }

  /** Serves one guest connection: hello → seat, act → applied for that seat only, chat → posted as that seat. */
  accept(t: Transport): void {
    this.links.add(t);
    let seat: SeatRec | null = null;
    t.onMessage((msg: NetMessage) => {
      if (!msg || typeof msg !== 'object') return;
      const mine = seat && seat.transport === t ? seat : null;
      if (msg.t === 'hello') {
        if (mine) {
          // Repeated hello (the guest retries until welcomed): just re-confirm.
          t.send({ t: 'welcome', me: mine.id });
          t.send({ t: 'seats', seats: this.tableSeats() });
          return;
        }
        if (seat) return; // this link lost its seat; ignore
        const res = this.admit(t, cleanName((msg as { name?: unknown }).name));
        if (typeof res === 'string') {
          t.send({ t: 'reject', reason: res });
          t.close();
          return;
        }
        seat = res;
      } else if (msg.t === 'act') {
        const id = (msg as { id?: unknown }).id;
        const result = mine ? this.game.act(mine.id, (msg as { intent?: unknown }).intent) : networkError('You do not have a seat at this table.');
        t.send({ t: 'ack', id: typeof id === 'number' ? id : -1, result });
      } else if (msg.t === 'chat') {
        if (mine) this.postChat(mine.id, (msg as { text?: unknown }).text);
      }
    });
    t.onClose(() => {
      this.links.delete(t);
      if (seat && seat.transport === t) this.drop(seat);
    });
  }

  /** Sends a freshly seated guest everything it needs, in order. */
  private greet(seat: SeatRec): void {
    const t = seat.transport!;
    t.send({ t: 'welcome', me: seat.id });
    t.send({ t: 'tableSize', size: this.size });
    t.send({ t: 'setup', setup: this.setupConfig });
    t.send({ t: 'chatLog', messages: this.chatHistory(), replace: true });
  }

  private admit(t: Transport, requested: string): SeatRec | RejectReason {
    if (this.gamesStarted > 0) {
      // A dropped player may come back, identified by name.
      const key = requested.toLowerCase();
      const seat = this.seats.find(
        (s) => s.kind === 'remote' && !s.connected && key !== '' && (s.requested.toLowerCase() === key || s.name.toLowerCase() === key),
      );
      if (seat) {
        seat.transport = t;
        seat.connected = true;
        this.greet(seat);
        this.emitSeats();
        this.attachFeed(seat);
        return seat;
      }
    }
    if (this.game.inProgress) return 'started';
    // Between games, a dropped guest's seat is freed for a newcomer.
    for (const s of this.seats.filter((x) => !x.connected)) this.unseat(s);
    const id = this.openSeatId();
    if (id === null) return 'full';
    const seat = this.newSeat(id, 'remote', requested);
    seat.transport = t;
    this.greet(seat);
    this.insert(seat);
    return seat;
  }

  private drop(seat: SeatRec): void {
    seat.detachFeed?.();
    seat.detachFeed = null;
    seat.transport = null;
    if (this.gamesStarted === 0) {
      // Waiting room: the seat is simply freed.
      this.seats = this.seats.filter((s) => s !== seat);
      this.renameAll();
    } else {
      seat.connected = false;
    }
    this.emitSeats();
  }

  // ----- start / play again ------------------------------------------------

  start(setup?: SetupConfig): StartResult {
    if (this.game.inProgress) return { ok: false, error: 'A game is already in progress.' };
    if (setup !== undefined) {
      const problem = validateSetup(setup);
      if (problem) return { ok: false, error: problem };
    }
    for (let id = 0; id < this.size; id++) {
      const s = this.seats.find((x) => x.id === id);
      if (!s) return { ok: false, error: `Waiting for players: all ${this.size} seats must be filled.` };
      if (!s.connected) return { ok: false, error: `Waiting for ${s.name} to reconnect.` };
    }
    if (setup !== undefined) {
      this.setup = cloneSetup(setup);
      for (const s of this.seats) s.transport?.send({ t: 'setup', setup: this.setupConfig });
    }

    for (const s of this.seats) {
      s.detachFeed?.();
      s.detachFeed = null;
    }
    this.seats.sort((a, b) => a.id - b.id);
    this.renameAll();

    // Play again: the captain passes to the next seat clockwise (R-play-again).
    const prev = this.game.captain;
    const captain = prev === null ? undefined : (((prev + 1) % this.size) as PlayerId);
    const seed = this.nextSeed();
    this.gamesStarted++;
    this.emitSeats();
    this.game.start({ seed, names: this.seats.map((s) => s.name), setup: this.setupConfig, captain });
    for (const s of this.seats) this.attachFeed(s);
    this.setStatus('connected');
    return { ok: true };
  }

  dispose(): void {
    for (const s of this.seats) {
      s.detachFeed?.();
      s.detachFeed = null;
    }
    for (const t of [...this.links]) t.close();
    this.seatSubs.clear();
    this.sizeSubs.clear();
    this.statusSubs.clear();
    this.chatSubs.clear();
  }

  // ----- internals ---------------------------------------------------------

  private newSeat(id: PlayerId, kind: SeatRec['kind'], requested: string): SeatRec {
    return { id, kind, requested, name: '', connected: true, order: this.nextOrder++, transport: null, detachFeed: null };
  }

  private insert(seat: SeatRec): void {
    this.seats.push(seat);
    this.seats.sort((a, b) => a.id - b.id);
    this.renameAll();
    this.emitSeats();
  }

  private openSeatId(): PlayerId | null {
    for (let id = 0; id < this.size; id++) if (!this.seats.some((s) => s.id === id)) return id as PlayerId;
    return null;
  }

  /** Removes a seat record (and its feed / AI driver). Does not emit. */
  private unseat(seat: SeatRec): void {
    seat.detachFeed?.();
    seat.detachFeed = null;
    this.seats = this.seats.filter((s) => s !== seat);
  }

  /** Each AI seat's randomness; derived from the table seed so seeded tables replay identically. */
  private aiRand(seat: PlayerId): () => number {
    if (this.firstSeed === undefined) return Math.random;
    return makeRng(((this.firstSeed ^ 0x5eed5eed) + (seat - 1) * 0x9e3779b1) | 0);
  }

  /** Names are recomputed only outside games; during a game they are fixed in the state. */
  private renameAll(): void {
    if (this.game.inProgress) return;
    for (const s of this.seats) if (s.kind === 'ai') s.requested = aiSeatName(s.id, this.size);
    const byOrder = [...this.seats].sort((a, b) => a.order - b.order);
    uniqueNames(byOrder).forEach((name, i) => (byOrder[i].name = name));
  }

  private nextSeed(): number {
    if (this.gamesStarted === 0 && this.firstSeed !== undefined) return this.firstSeed;
    const r = this.seedRng ?? Math.random;
    return Math.floor(r() * 2 ** 31);
  }

  private attachFeed(seat: SeatRec): void {
    if (!this.game.started) return;
    if (seat.kind === 'remote' && seat.transport) {
      const t = seat.transport;
      seat.detachFeed = this.game.subscribe(seat.id, (view) => t.send({ t: 'view', view }));
    } else if (seat.kind === 'ai' && seat.ai) {
      seat.detachFeed = attachAISeat(this.game, seat.id, { rand: seat.ai.rand, delayMs: seat.ai.delayMs });
    }
  }

  private emitSeats(): void {
    const seats = this.tableSeats();
    for (const s of this.seats) s.transport?.send({ t: 'seats', seats });
    for (const cb of [...this.seatSubs]) cb(seats);
  }

  private setStatus(s: SessionStatus): void {
    if (s === this.status) return;
    this.status = s;
    for (const cb of [...this.statusSubs]) cb(s);
  }
}
