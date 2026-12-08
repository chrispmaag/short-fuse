/**
 * Session factory: the only networking API the UI needs.
 *
 *   startVsAI   – in-page host; human = seat 0, AI = seat 1, game starts at once
 *   hostOnline  – in-page host = seat 0; one guest joins the waiting room,
 *                 then the host calls session.start()
 *   joinOnline  – guest; talks to a remote host over PeerJS or BroadcastChannel
 *
 * Every GameSession.subscribe / onStatus / onSeats / onChat call fires
 * immediately with the latest value (if any) and then on every change.
 * onChat always receives the FULL chat history (oldest first), never a delta.
 */
import type {
  ChatMessage,
  GameSession,
  GameState,
  Intent,
  PlayerId,
  PlayerView,
  SetupConfig,
  StartResult,
  TransportKind,
} from '../engine/types';
import { makeRng } from '../engine/rng';
import { validateSetup } from '../engine/setup';
import { TableHost } from './host';
import { connectClient } from './client';
import { networkError, type ActResult } from './protocol';
import { withHeartbeat, type HeartbeatOptions, type Transport, type TransportListener } from './transport';
import { broadcastConnect, broadcastListen } from './broadcast';
import { CodeTakenError, peerConnect, peerListen } from './peer';

// ---------------------------------------------------------------------------
// Table codes
// ---------------------------------------------------------------------------

/** Uppercase letters and digits without look-alikes (no I, L, O, 0, 1). */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 5;

export function randomCode(): string {
  const bytes = new Uint32Array(CODE_LENGTH);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < CODE_LENGTH; i++) bytes[i] = Math.floor(Math.random() * 2 ** 32);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** Uppercases and strips whitespace/dashes from user-typed codes. */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidCode(code: string): boolean {
  return code.length === CODE_LENGTH && [...code].every((ch) => CODE_ALPHABET.includes(ch));
}

function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

/** Generous timeout: hidden tabs may only run timers about once a minute. */
const HEARTBEAT: HeartbeatOptions = { intervalMs: 5000, timeoutMs: 150000 };

// ---------------------------------------------------------------------------
// Host-side session (shared by vs-AI and online host)
// ---------------------------------------------------------------------------

function hostSession(table: TableHost, onDispose: () => void): GameSession {
  let disposed = false;
  const unsubs = new Set<() => void>();
  const track = (unsub: () => void): (() => void) => {
    unsubs.add(unsub);
    return () => {
      unsubs.delete(unsub);
      unsub();
    };
  };
  return {
    // The host is always seat 0 (compaction keeps join order and the host joined first).
    get me(): PlayerId {
      return 0;
    },
    get setupConfig(): SetupConfig {
      return table.setupConfig;
    },
    subscribe(cb: (v: PlayerView) => void) {
      return track(table.game.subscribe(0, cb));
    },
    onStatus(cb) {
      return track(table.onStatus(cb));
    },
    onSeats(cb) {
      return track(table.onSeats(cb));
    },
    onChat(cb: (messages: ChatMessage[]) => void) {
      return track(table.onChat(cb));
    },
    sendChat(text: string) {
      if (!disposed) table.postChat(0, text);
    },
    act(intent: Intent): Promise<ActResult> {
      if (disposed) return Promise.resolve(networkError('This game has been closed.'));
      return Promise.resolve(table.game.act(0, intent));
    },
    start(setup?: SetupConfig): StartResult {
      if (disposed) return { ok: false, error: 'This game has been closed.' };
      return table.start(setup);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const u of [...unsubs]) u();
      unsubs.clear();
      table.dispose();
      onDispose();
    },
    debugState(): GameState | null {
      return table.game.debugState();
    },
  };
}

// ---------------------------------------------------------------------------
// Vs AI
// ---------------------------------------------------------------------------

export interface VsAIOptions {
  setup: SetupConfig;
  seed?: number;
  name?: string;
  /** Delay before each AI move, in ms (default 700). */
  aiDelayMs?: number;
}

export const AI_NAME = 'AI Partner';

/** Human = seat 0, AI teammate = seat 1; the game starts immediately. start() = play again. */
export function startVsAI(opts: VsAIOptions): GameSession {
  const seed = opts.seed ?? randomSeed();
  const table = new TableHost({ hostName: opts.name?.trim() || 'You', setup: opts.setup, seed });
  // The AI's own randomness is derived from the seed so ?seed=N games replay identically.
  table.addAI(AI_NAME, { rand: makeRng(seed ^ 0x5eed5eed), delayMs: opts.aiDelayMs ?? 700 });
  const res = table.start();
  if (!res.ok) throw new Error(res.error);
  return hostSession(table, () => {});
}

// ---------------------------------------------------------------------------
// Online host
// ---------------------------------------------------------------------------

export interface HostWithListenerOptions {
  name: string;
  setup: SetupConfig;
  seed?: number;
  heartbeat?: HeartbeatOptions | null;
}

/**
 * Runs an online table on any TransportListener. Status is 'waiting' until the
 * host calls start(); see TableHost for seat rules.
 */
export function hostWithListener(listener: TransportListener, opts: HostWithListenerOptions): GameSession {
  const table = new TableHost({ hostName: opts.name, setup: opts.setup, seed: opts.seed });
  const unsubConn = listener.onConnection((raw) => {
    table.accept(opts.heartbeat ? withHeartbeat(raw, opts.heartbeat) : raw);
  });
  return hostSession(table, () => {
    unsubConn();
    listener.close();
  });
}

export interface HostOnlineOptions {
  name: string;
  setup: SetupConfig;
  seed?: number;
  kind: TransportKind;
  code?: string;
}

export async function hostOnline(opts: HostOnlineOptions): Promise<{ code: string; session: GameSession }> {
  const problem = validateSetup(opts.setup);
  if (problem) throw new Error(`Invalid setup: ${problem}`);
  const fixed = opts.code ? normalizeCode(opts.code) : null;
  for (let attempt = 0; ; attempt++) {
    const code = fixed ?? randomCode();
    try {
      const listener = opts.kind === 'peer' ? await peerListen(code) : broadcastListen(code);
      return {
        code,
        session: hostWithListener(listener, { name: opts.name, setup: opts.setup, seed: opts.seed, heartbeat: HEARTBEAT }),
      };
    } catch (err) {
      // A random code that happens to be taken: just pick another.
      if (err instanceof CodeTakenError && !fixed && attempt < 5) continue;
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Online guest
// ---------------------------------------------------------------------------

export interface JoinOnlineOptions {
  code: string;
  name: string;
  kind: TransportKind;
}

export async function joinOnline(opts: JoinOnlineOptions): Promise<GameSession> {
  const code = normalizeCode(opts.code);
  if (!isValidCode(code)) throw new Error(`"${opts.code}" is not a valid table code.`);
  const raw = opts.kind === 'peer' ? await peerConnect(code) : broadcastConnect(code);
  return joinWithTransport(raw, { name: opts.name, heartbeat: HEARTBEAT });
}

/** Guest session over an already-open transport (used by joinOnline and tests). */
export function joinWithTransport(
  raw: Transport,
  opts: { name: string; heartbeat?: HeartbeatOptions | null; joinTimeoutMs?: number },
): Promise<GameSession> {
  const t = opts.heartbeat ? withHeartbeat(raw, opts.heartbeat) : raw;
  // Name cleanup, defaults and dedupe happen on the host.
  return connectClient(t, { name: opts.name, joinTimeoutMs: opts.joinTimeoutMs });
}
