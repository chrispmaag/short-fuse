/**
 * Short Fuse — shared contract.
 *
 * Short Fuse is a cooperative wire-cutting deduction game: the team must cut
 * every wire on every stand before the detonator runs out, without ever
 * cutting a red wire. Every team member codes against this file. Change it
 * only with the coordinator's agreement; additive, backwards-compatible fields
 * are fine. Rule IDs (R-xx) refer to docs/RULES.md.
 */

// ---------------------------------------------------------------------------
// Wires
// ---------------------------------------------------------------------------

export type WireColor = 'blue' | 'yellow' | 'red';

/**
 * The value a wire has during play (R-values):
 *   blue   → its number 1..12
 *   yellow → 'yellow' (every yellow wire has the same play value)
 *   red    → 'red'    (every red wire has the same play value)
 */
export type WireValue = number | 'yellow' | 'red';

/** Values a player may name in a cut: a blue number or 'yellow' (never 'red'). */
export type CutValue = number | 'yellow';

export interface Wire {
  color: WireColor;
  /**
   * Sort key, used only to order a stand. Blue n → n; yellow k → k + 0.1;
   * red k → k + 0.5 (k = 1..11). Sort keys are unique per color, but two blue
   * wires share a key (4 copies of each blue number).
   */
  sort: number;
}

export const BLUE_MAX = 12;
export const BLUE_COPIES = 4;
/** Yellow and red wires each come in 11 kinds, k = 1..11. */
export const COLORED_KINDS = 11;

/** Play value of a wire. */
export function wireValue(w: Wire): WireValue {
  return w.color === 'blue' ? w.sort : w.color;
}

/** Address of one wire position: seat, which of that seat's stands, slot index on that stand. */
export interface WireRef {
  player: PlayerId;
  stand: number;
  slot: number;
}

/** Address within the acting player's own hand. */
export interface OwnRef {
  stand: number;
  slot: number;
}

// ---------------------------------------------------------------------------
// Setup (replaces mission cards: original presets + a custom picker)
// ---------------------------------------------------------------------------

/**
 * "inPlay of drawn" colored wires (R-setup-colored). drawn kinds are picked at
 * random out of 11; their markers go on the board. If inPlay === drawn the
 * markers are "certain"; if inPlay < drawn the markers are "possible" (?) and
 * drawn − inPlay of those wires are secretly set aside, out of the game.
 */
export interface ColoredSpec {
  inPlay: number;
  drawn: number;
}

export interface SetupConfig {
  /** Blue values used are 1..blueMax (4 copies each). 12 = the full set. */
  blueMax: number;
  red: ColoredSpec;
  /** yellow.inPlay must be even (0, 2 or 4) so yellow wires can always be cut in pairs. */
  yellow: ColoredSpec;
}

export type PresetId = 'training' | 'standard' | 'tricky' | 'hard';

export interface Preset {
  id: PresetId;
  label: string;
  description: string;
  setup: SetupConfig;
}

/** Original difficulty presets offered in the lobby (plus a custom picker). */
export const PRESETS: readonly Preset[] = [
  {
    id: 'training',
    label: 'Training',
    description: 'Blue wires 1–6 only. No red, no yellow.',
    setup: { blueMax: 6, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } },
  },
  {
    id: 'standard',
    label: 'Standard',
    description: 'All 48 blue wires, 1 red and 2 yellow (positions known).',
    setup: { blueMax: 12, red: { inPlay: 1, drawn: 1 }, yellow: { inPlay: 2, drawn: 2 } },
  },
  {
    id: 'tricky',
    label: 'Tricky',
    description: 'All blue, 1 red out of 2 possible, 2 yellow out of 3 possible.',
    setup: { blueMax: 12, red: { inPlay: 1, drawn: 2 }, yellow: { inPlay: 2, drawn: 3 } },
  },
  {
    id: 'hard',
    label: 'Hard',
    description: 'All blue, 2 red and 4 yellow (positions known).',
    setup: { blueMax: 12, red: { inPlay: 2, drawn: 2 }, yellow: { inPlay: 4, drawn: 4 } },
  },
];

/** Board marker for a drawn red/yellow kind. */
export interface ColorMarker {
  color: 'red' | 'yellow';
  /** Sort key of the drawn kind (e.g. 7.5 = a red between 7 and 8). */
  sort: number;
  /** true = this wire is definitely in play; false = "?" (maybe in play). */
  certain: boolean;
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

/** Seats are numbered 0..playerCount-1 in turn (clockwise) order. */
export type PlayerId = 0 | 1 | 2 | 3 | 4;
/** The engine supports 2..5 players; sessions/UI currently seat exactly 2. */
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 5;
export const SESSION_PLAYERS = 2;
export const MAX_NAME_LENGTH = 20;

/** Stands per seat (R-stands): 2p → 2/2; 3p → captain 2, others 1; 4–5p → 1 each. */
export function standsFor(playerCount: number, isCaptain: boolean): number {
  if (playerCount === 2) return 2;
  if (playerCount === 3) return isCaptain ? 2 : 1;
  return 1;
}

/** The team survives playerCount − 1 wrong (non-red) cuts; mistake number playerCount explodes the bomb (R-detonator). */
export function detonatorLimit(playerCount: number): number {
  return playerCount;
}

export interface StandState {
  /** Wires on this stand, in ascending sort order. Positions never change. */
  wires: Wire[];
  /** cut[i] — wire i has been cut (or, for red, revealed) and lies face-up. */
  cut: boolean[];
}

export interface PlayerState {
  id: PlayerId;
  name: string;
  stands: StandState[];
  /** The once-per-game Dual Scanner (R-scanner) has been used. */
  scannerUsed: boolean;
}

/** An info token on the table, pointing at one wire and showing its true value. Never red. */
export interface InfoToken {
  at: WireRef;
  value: number | 'yellow';
}

// ---------------------------------------------------------------------------
// Game state (authoritative — only the host / engine sees all of it)
// ---------------------------------------------------------------------------

/**
 * setup – seats place their opening info token in turn, captain first (R-setup-info)
 * play  – normal turns
 * over  – finished; `outcome` is set
 */
export type Phase = 'setup' | 'play' | 'over';

export type Outcome =
  | { result: 'win' }
  | { result: 'lose'; reason: 'red' | 'detonator' };

/**
 * A decision the engine is waiting on from a player who is NOT necessarily the
 * active one (R-scanner). While `pending` is set, the only legal action is
 * `choose` from `pending.chooser`.
 *   scannerCut  – both scanned wires matched: chooser picks which one is cut.
 *   scannerInfo – neither matched (and neither is red): chooser picks which one gets the info token.
 */
export interface PendingChoice {
  kind: 'scannerCut' | 'scannerInfo';
  chooser: PlayerId;
  actor: PlayerId;
  options: [WireRef, WireRef];
  value: CutValue;
}

export type LogEntry =
  | { type: 'setupInfo'; turn: number; player: PlayerId; at: WireRef; value: number }
  | {
      type: 'dualCut';
      turn: number;
      player: PlayerId;
      /** One target, or two when the Dual Scanner was used. */
      targets: WireRef[];
      value: CutValue;
      success: boolean;
      /** On success: the target wire actually cut, and the actor's own wire cut. */
      cutTarget?: WireRef;
      cutOwn?: WireRef;
      /** On failure without explosion: where the info token went and what it shows. */
      info?: InfoToken;
      /** On failure: true if a red wire was cut (bomb exploded). */
      red?: boolean;
      /** Detonator count after this action. */
      mistakes: number;
    }
  | { type: 'soloCut'; turn: number; player: PlayerId; value: CutValue; wires: WireRef[] }
  | { type: 'revealReds'; turn: number; player: PlayerId; wires: WireRef[] }
  | { type: 'end'; turn: number; outcome: Outcome };

export interface GameState {
  seed: number;
  /** Internal seeded-RNG state (see rng.ts). */
  rng: number;
  setup: SetupConfig;
  players: PlayerState[];
  captain: PlayerId;
  current: PlayerId;
  phase: Phase;
  /** 1-based; increments each time the turn passes. */
  turn: number;
  /** Wrong non-red cuts so far. The bomb explodes when mistakes reaches detonatorLimit(playerCount). */
  mistakes: number;
  infoTokens: InfoToken[];
  markers: ColorMarker[];
  /** Wires drawn but set aside (out of play). Never shown to any player until the game ends. */
  setAside: Wire[];
  pending: PendingChoice | null;
  outcome: Outcome | null;
  log: LogEntry[];
}

// ---------------------------------------------------------------------------
// Actions and results
// ---------------------------------------------------------------------------

export type Action =
  /** Setup phase: point the opening info token at one of your own blue wires. */
  | { type: 'setupInfo'; player: PlayerId; wire: OwnRef }
  /**
   * Dual cut (R-dual). `targets` has 1 entry, or 2 entries (same teammate) to use
   * the Dual Scanner. `own` optionally picks which of your matching wires to cut
   * on success; default = your leftmost uncut matching wire (first stand first).
   */
  | { type: 'dualCut'; player: PlayerId; targets: WireRef[]; value: CutValue; own?: OwnRef }
  /** Solo cut (R-solo): cut all remaining wires of `value`, which must all be in your hand (2 or 4). */
  | { type: 'soloCut'; player: PlayerId; value: CutValue }
  /** Reveal your red wires (R-reveal): only when every uncut wire you hold is red. */
  | { type: 'revealReds'; player: PlayerId }
  /** Resolve `pending`: index into pending.options. */
  | { type: 'choose'; player: PlayerId; option: 0 | 1 };

/** Action without the `player` field — what the UI submits for its own seat. */
export type Intent =
  | { type: 'setupInfo'; wire: OwnRef }
  | { type: 'dualCut'; targets: WireRef[]; value: CutValue; own?: OwnRef }
  | { type: 'soloCut'; value: CutValue }
  | { type: 'revealReds' }
  | { type: 'choose'; option: 0 | 1 };

export type RuleErrorCode =
  | 'GAME_OVER'
  | 'NOT_YOUR_TURN'
  | 'WRONG_PHASE'
  | 'PENDING_CHOICE'
  | 'NO_PENDING_CHOICE'
  | 'UNKNOWN_PLAYER'
  | 'BAD_REF'
  | 'ALREADY_CUT'
  | 'NOT_BLUE'
  | 'BAD_TARGET'
  | 'BAD_VALUE'
  | 'VALUE_NOT_IN_HAND'
  | 'SCANNER_USED'
  | 'SOLO_NOT_ALLOWED'
  | 'NOT_ALL_RED';

export type Result =
  | { ok: true; state: GameState }
  | { ok: false; code: RuleErrorCode; error: string };

// ---------------------------------------------------------------------------
// Player view (what one player — human or AI — is allowed to know)
// ---------------------------------------------------------------------------

/**
 * One wire position as a given viewer sees it.
 *   - my own wires: `wire` always present (I can see my whole hand)
 *   - others' wires: `wire` present only once cut (face-up); else null
 * Info tokens are listed separately (PlayerView.infoTokens).
 */
export interface SlotView {
  cut: boolean;
  wire: Wire | null;
}

export interface SeatView {
  id: PlayerId;
  name: string;
  isCaptain: boolean;
  stands: SlotView[][];
  scannerUsed: boolean;
  /** Uncut wires left in this seat's hand. */
  remaining: number;
}

export interface PlayerView {
  me: PlayerId;
  playerCount: number;
  /** Every seat, indexed by PlayerId (including me, with my wires visible). */
  seats: SeatView[];
  setup: SetupConfig;
  markers: ColorMarker[];
  infoTokens: InfoToken[];
  captain: PlayerId;
  current: PlayerId;
  phase: Phase;
  turn: number;
  mistakes: number;
  /** detonatorLimit(playerCount): mistakes reaching this explodes the bomb. */
  mistakeLimit: number;
  /** Blue values with all 4 copies cut (validation markers). Plus 'yellow' once every in-play yellow is cut. */
  validated: CutValue[];
  pending: PendingChoice | null;
  outcome: Outcome | null;
  log: LogEntry[];
  /** Only once phase === 'over': every seat's full stands and the set-aside wires. */
  final?: { stands: Wire[][][]; setAside: Wire[] };
}

// ---------------------------------------------------------------------------
// Engine API (implemented in src/engine/*)
// ---------------------------------------------------------------------------

export interface CreateGameOptions {
  seed: number;
  /** One name per seat, MIN_PLAYERS..MAX_PLAYERS entries. createGame throws otherwise. */
  names: string[];
  setup: SetupConfig;
  /** Defaults to a seeded-random captain. */
  captain?: PlayerId;
}

/*
 * src/engine/setup.ts  : validateSetup(cfg: SetupConfig): string | null   (null = OK; else a message)
 *                        buildWireSet(...) helpers as needed
 * src/engine/game.ts   : createGame(opts: CreateGameOptions): GameState   (throws on bad options)
 *                        applyAction(state: GameState, action: Action): Result   (pure; never mutates input)
 *                        legalIntents(state: GameState, player: PlayerId): Intent[]
 *                          – every legal intent for that player right now (dual cuts listed
 *                            without the Dual Scanner and without `own`). Used by tests and AI.
 * src/engine/view.ts   : projectView(state: GameState, player: PlayerId): PlayerView
 * src/engine/ai.ts     : decideAI(view: PlayerView, rand: () => number): Intent | null
 *                        (null = nothing for this seat to do right now). Must only use the view.
 * src/engine/rng.ts    : seeded RNG (mulberry32), already present.
 */

// ---------------------------------------------------------------------------
// Session API (implemented in src/net/session.ts) — what the UI talks to
// ---------------------------------------------------------------------------

/**
 * waiting      – at the table, game not started yet (online: waiting room)
 * connected    – game in progress or finished; views are flowing
 * disconnected – a guest lost the host
 */
export type SessionStatus = 'waiting' | 'connected' | 'disconnected';

/** A seat at a table. Seat 0 is always the host. */
export interface TableSeat {
  id: PlayerId;
  name: string;
  isHost: boolean;
  isAI: boolean;
  connected: boolean;
}

export type StartResult = { ok: true } | { ok: false; error: string };

export interface ChatMessage {
  /** Monotonic per table. */
  id: number;
  from: PlayerId;
  name: string;
  text: string;
  /** ms since epoch (host clock). */
  at: number;
}

export const MAX_CHAT_LENGTH = 300;

export interface GameSession {
  readonly me: PlayerId;
  /** Called immediately with the current view (if any) and on every change. Returns unsubscribe. */
  subscribe(cb: (view: PlayerView) => void): () => void;
  onStatus(cb: (status: SessionStatus) => void): () => void;
  act(intent: Intent): Promise<{ ok: true } | { ok: false; code: RuleErrorCode | 'NETWORK'; error: string }>;
  /** Called immediately with the current seats and on every change. */
  onSeats(cb: (seats: TableSeat[]) => void): () => void;
  /** Free-text table chat (online and vs-AI; the AI never chats). Called immediately with history, then on each new message. */
  onChat(cb: (messages: ChatMessage[]) => void): () => void;
  sendChat(text: string): void;
  /** The setup the next start() will use (host may change it between games). */
  readonly setupConfig: SetupConfig;
  /**
   * Host-side only. Starts a game with the seated players (exactly SESSION_PLAYERS
   * seats), or — once the current game is over — starts a fresh one ("Play again",
   * captain passes to the next seat). Optional `setup` replaces the setup config.
   * Not allowed while a game is in progress.
   */
  start?(setup?: SetupConfig): StartResult;
  dispose(): void;
  /** Host-side only: full authoritative state, for ?debug=1 tests. */
  debugState?(): GameState | null;
}

export type TransportKind = 'peer' | 'broadcast';

/*
 * src/net/session.ts:
 *   startVsAI(opts: { setup: SetupConfig; seed?: number; name?: string; aiDelayMs?: number }): GameSession
 *     – human = seat 0, AI teammate = seat 1; the game starts immediately. start() = play again.
 *       The AI also answers any PendingChoice addressed to it.
 *   hostOnline(opts: { name: string; setup: SetupConfig; seed?: number; kind: TransportKind; code?: string })
 *     : Promise<{ code: string; session: GameSession }>
 *     – host = seat 0, status 'waiting' until the guest joins; host calls session.start().
 *   joinOnline(opts: { code: string; name: string; kind: TransportKind }): Promise<GameSession>
 *     – resolves once seated (seat 1); rejects if the table is full or started.
 *   Names are trimmed and capped at MAX_NAME_LENGTH; duplicates made unique ("Sam (2)");
 *   empty → "Player <seat+1>".
 *
 * URL params (UI): ?join=CODE, ?seed=N, ?net=broadcast, ?debug=1 → window.__sf =
 *   { session: GameSession, state(): GameState | null, view(): PlayerView | null }.
 */
