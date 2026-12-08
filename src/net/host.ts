/**
 * Authoritative host side.
 *
 * GameHost  – owns the GameState and pushes a fresh projectView to every
 *             subscribed seat whenever the state changes. Views are delivered
 *             synchronously inside act(), so a remote guest always receives
 *             the new view before the ack for its action.
 * TableHost – the table around it: SESSION_PLAYERS seats (host, remote guest
 *             or AI), the waiting room, the setup config, start / play again
 *             (captain rotation), chat, names, disconnects and rejoins.
 * attachAISeat – drives one seat with decideAI from that seat's view only.
 */
import { decideAI } from '../engine/ai';
import { applyAction, cloneState, createGame, intentToAction } from '../engine/game';
import { makeRng } from '../engine/rng';
import { cloneSetup, validateSetup } from '../engine/setup';
import { projectView } from '../engine/view';
import {
  MAX_NAME_LENGTH,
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
  /** Join order; seats are compacted in this order at start(). */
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
}

/**
 * A table hosted in this page, with exactly SESSION_PLAYERS seats. Seat 0 is
 * the local host player.
 * - Waiting room: a guest takes the free seat; leaving frees it.
 * - start(setup?): needs every seat filled and connected; deals a new game.
 *   The first captain is random (from the seed); play again passes the
 *   captain to the next seat clockwise.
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
  private readonly seedRng: (() => number) | null;
  private readonly firstSeed: number | undefined;

  constructor(opts: TableHostOptions) {
    const problem = validateSetup(opts.setup);
    if (problem) throw new RangeError(`Invalid setup: ${problem}`);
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

  /** Adds an AI teammate in the free seat (before the first start). */
  addAI(name: string, opts: { rand: () => number; delayMs?: number }): PlayerId | null {
    if (this.gamesStarted > 0 || this.seats.length >= SESSION_PLAYERS) return null;
    const seat = this.newSeat(this.freeSeatId(), 'ai', cleanName(name));
    seat.ai = { rand: opts.rand, delayMs: opts.delayMs };
    this.insert(seat);
    return seat.id;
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
    this.seats = this.seats.filter((s) => s.connected);
    if (this.seats.length >= SESSION_PLAYERS) return 'full';
    const seat = this.newSeat(this.freeSeatId(), 'remote', requested);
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
    const playing = this.seats.filter((s) => s.connected).sort((a, b) => a.order - b.order);
    if (playing.length !== SESSION_PLAYERS) {
      return { ok: false, error: `Waiting for players: ${SESSION_PLAYERS} are needed to start.` };
    }
    if (setup !== undefined) {
      this.setup = cloneSetup(setup);
      for (const s of this.seats) s.transport?.send({ t: 'setup', setup: this.setupConfig });
    }

    for (const s of this.seats) {
      s.detachFeed?.();
      s.detachFeed = null;
    }
    playing.forEach((s, i) => (s.id = i as PlayerId));
    this.seats = playing;
    this.renameAll();

    // Play again: the captain passes to the next seat clockwise (R-play-again).
    const prev = this.game.captain;
    const captain = prev === null ? undefined : (((prev + 1) % SESSION_PLAYERS) as PlayerId);
    const seed = this.nextSeed();
    this.gamesStarted++;
    for (const s of this.seats) s.transport?.send({ t: 'welcome', me: s.id });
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

  private freeSeatId(): PlayerId {
    for (let id = 0; id < SESSION_PLAYERS; id++) if (!this.seats.some((s) => s.id === id)) return id as PlayerId;
    throw new Error('No free seat');
  }

  /** Names are recomputed only outside games; during a game they are fixed in the state. */
  private renameAll(): void {
    if (this.game.inProgress) return;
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
