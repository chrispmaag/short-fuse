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
  /**
   * Deal equipment cards (R-equipment). Optional for backwards compatibility:
   * missing = false. When true, playerCount cards are drawn at random from the
   * EQUIPMENT whose value <= blueMax.
   */
  equipment?: boolean;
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
    description: 'All 48 blue wires, 1 red and 2 yellow (positions known). Equipment.',
    setup: { blueMax: 12, red: { inPlay: 1, drawn: 1 }, yellow: { inPlay: 2, drawn: 2 }, equipment: true },
  },
  {
    id: 'tricky',
    label: 'Tricky',
    description: 'All blue, 1 red out of 2 possible, 2 yellow out of 3 possible. Equipment.',
    setup: { blueMax: 12, red: { inPlay: 1, drawn: 2 }, yellow: { inPlay: 2, drawn: 3 }, equipment: true },
  },
  {
    id: 'hard',
    label: 'Hard',
    description: 'All blue, 2 red and 4 yellow (positions known). Equipment.',
    setup: { blueMax: 12, red: { inPlay: 2, drawn: 2 }, yellow: { inPlay: 4, drawn: 4 }, equipment: true },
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
// Equipment (R-equipment). Our own names and wording; one card per value 1..12.
// ---------------------------------------------------------------------------

export type EquipmentId =
  | 'mismatchTag'
  | 'wireSwap'
  | 'tripleScanner'
  | 'markerPen'
  | 'standSweep'
  | 'fuseRewind'
  | 'recharge'
  | 'teamPing'
  | 'shockAbsorber'
  | 'eitherOrProbe'
  | 'handOff'
  | 'matchTag';

/**
 * anytime     – any seat, any moment of phase 'play' with no pending choice (even off-turn)
 * yourTurn    – only the current seat, as part of (or instead of) its turn action
 * startOfTurn – only the current seat, before it takes its turn action
 */
export type EquipmentTiming = 'anytime' | 'yourTurn' | 'startOfTurn';

export interface EquipmentDef {
  id: EquipmentId;
  /** Unlocks once at least 2 blue wires of this value have been cut. */
  value: number;
  name: string;
  timing: EquipmentTiming;
  /** Player-facing effect text (shown on the card / tooltip). */
  text: string;
}

export const EQUIPMENT: readonly EquipmentDef[] = [
  { id: 'mismatchTag', value: 1, name: 'Mismatch Tag', timing: 'anytime',
    text: 'Tag two neighbouring wires in your own hand as different values. One of them may already be cut. (Two yellows, or two reds, always count as the same.)' },
  { id: 'wireSwap', value: 2, name: 'Wire Swap', timing: 'anytime',
    text: 'Pick one of your uncut wires and a teammate; they pick one of theirs. You trade them face-down, and each new wire is sorted into the stand the outgoing one left. Everyone sees which positions moved.' },
  { id: 'tripleScanner', value: 3, name: 'Triple Scanner', timing: 'yourTurn',
    text: 'During your dual cut, point at 3 wires of one teammate and name a value (not yellow). Works like the Dual Scanner, with three wires.' },
  { id: 'markerPen', value: 4, name: 'Marker Pen', timing: 'anytime',
    text: 'Place an info token on one of your own uncut blue wires.' },
  { id: 'standSweep', value: 5, name: 'Stand Sweep', timing: 'yourTurn',
    text: "During your dual cut, point at a teammate's entire stand and name a value (not yellow). Works like the Dual Scanner, with every uncut wire on that stand." },
  { id: 'fuseRewind', value: 6, name: 'Fuse Rewind', timing: 'anytime',
    text: 'Turn the detonator back by one mistake.' },
  { id: 'recharge', value: 7, name: 'Recharge', timing: 'anytime',
    text: 'Choose one or two players whose Dual Scanner is spent; it can be used again.' },
  { id: 'teamPing', value: 8, name: 'Team Ping', timing: 'anytime',
    text: 'Name a number 1–12. Every stand on the table reports whether it still holds an uncut blue wire of that number.' },
  { id: 'shockAbsorber', value: 9, name: 'Shock Absorber', timing: 'startOfTurn',
    text: 'Activate before your dual cut. If the cut misses this turn, the detonator does not move, and even a red wire does not explode (it stays hidden). A missed non-red wire still gets its info token.' },
  { id: 'eitherOrProbe', value: 10, name: 'Either-Or Probe', timing: 'yourTurn',
    text: 'During your dual cut, name two values you hold (yellow allowed). The cut succeeds if the wire is either one. Can be combined with a scanner.' },
  { id: 'handOff', value: 11, name: 'Hand Off', timing: 'yourTurn',
    text: 'Skip your action and choose which teammate goes next. Play continues clockwise from them.' },
  { id: 'matchTag', value: 12, name: 'Match Tag', timing: 'anytime',
    text: 'Tag two neighbouring wires in your own hand as the same value. One of them may already be cut. (Two yellows, or two reds, count as the same.)' },
];

export interface EquipmentCard {
  id: EquipmentId;
  value: number;
  used: boolean;
}

/** Match / Mismatch tag between slot and slot + 1 of one stand. */
export interface WireLabel {
  kind: 'equal' | 'notEqual';
  player: PlayerId;
  stand: number;
  /** Left wire of the pair; the tag covers slot and slot + 1. */
  slot: number;
}

/** Which multi-wire detector a dual cut uses (at most one per cut). */
export type Detector = 'scanner' | 'triple' | 'sweep';

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

/** Seats are numbered 0..playerCount-1 in turn (clockwise) order. */
export type PlayerId = 0 | 1 | 2 | 3 | 4;
/** The engine supports 2..5 players; sessions/UI currently seat exactly 2. */
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 5;
/** Default table size for a new table (vs-AI or online). Tables can be 2..MAX_PLAYERS seats. */
export const SESSION_PLAYERS = 2;
export const MAX_NAME_LENGTH = 20;

/**
 * Stands per seat (R-stands), as the user specified:
 *   2 players → 2 stands for the captain, 2 for the other player
 *   3 players → 2 stands for the captain, 1 for each other player
 *   4–5 players → 1 stand each
 */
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
 * active one (R-scanner, R-detectors, R-eq-wireSwap). While `pending` is set,
 * the only legal action is `choose` from `pending.chooser`.
 */
export interface PendingChoice {
  /**
   * scannerCut  – 2+ targets matched: chooser picks which one is cut.
   * scannerInfo – no target matched: chooser picks which non-red target gets the info token.
   * swapGive    – Wire Swap: chooser (the teammate) picks which of their uncut wires to give.
   * ownCut      – R-reveal-choice: a dual cut succeeded and the ACTOR (chooser = actor) holds
   *               2+ uncut wires of the matched value; they pick which one to reveal.
   *               In every other seat's view `options` is [] (positions are private).
   */
  kind: 'scannerCut' | 'scannerInfo' | 'swapGive' | 'ownCut';
  chooser: PlayerId;
  actor: PlayerId;
  /** The refs the chooser picks from (choose.option indexes this array). */
  options: WireRef[];
  /** The value named (scannerCut/scannerInfo); the matched value (ownCut). For swapGive: unused (0). */
  value: CutValue;
  /** Second value named with the Either-Or Probe, if any. */
  value2?: CutValue;
  /**
   * Additive (engineer): the actor's own wire held over the choice.
   * scannerCut – the `own` the actor named (if any), used if it has the chosen wire's value.
   * swapGive   – the actor's wire being given (always set).
   */
  own?: OwnRef;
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
      /** Second value named with the Either-Or Probe. */
      value2?: CutValue;
      /** Detector used (scanner = the seat's own Dual Scanner). */
      detector?: Detector;
      /** Equipment consumed by this cut (tripleScanner / standSweep / eitherOrProbe). */
      equipment?: EquipmentId[];
      /** Shock Absorber was active: a miss did not count. */
      stabilized?: boolean;
    }
  | { type: 'soloCut'; turn: number; player: PlayerId; value: CutValue; wires: WireRef[] }
  /** Equipment use. Detector/probe equipment is logged on its dualCut entry (`equipment`), not here. */
  | {
      type: 'equipment';
      turn: number;
      player: PlayerId;
      id: EquipmentId;
      /** markerPen: the token placed. */
      info?: InfoToken;
      /** matchTag / mismatchTag. */
      label?: WireLabel;
      /** fuseRewind: detonator count after. */
      mistakes?: number;
      /** recharge: seats whose scanner was restored. */
      seats?: PlayerId[];
      /** teamPing: number asked and the yes/no per seat per stand ([seat][stand]). */
      ping?: { value: number; answers: boolean[][] };
      /** handOff: who goes next. */
      next?: PlayerId;
      /**
       * wireSwap, once complete: where each wire left from and where it was inserted
       * (positions only, never values). `given` = actor's wire, `received` = teammate's wire.
       */
      swap?: { given: { from: WireRef; to: WireRef }; received: { from: WireRef; to: WireRef } };
    }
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
  /** Equipment cards on the board (empty when setup.equipment is falsy). Optional for old fixtures: missing = []. */
  equipment?: EquipmentCard[];
  /** Match / Mismatch tags. Missing = []. */
  labels?: WireLabel[];
  /** Shock Absorber active for the current seat's turn. Cleared when the turn passes. */
  stabilized?: boolean;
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
  | {
      type: 'dualCut';
      player: PlayerId;
      targets: WireRef[];
      value: CutValue;
      own?: OwnRef;
      /**
       * R-detectors. Omitted: 1 target = plain cut, 2 targets = Dual Scanner (back-compat).
       * 'scanner' = 2 targets (own Dual Scanner); 'triple' = 3 targets (Triple Scanner card);
       * 'sweep' = every uncut wire of ONE teammate stand (Stand Sweep card).
       */
      detector?: Detector;
      /** Either-Or Probe card: a second value the actor also holds. */
      value2?: CutValue;
    }
  /** Solo cut (R-solo): cut all remaining wires of `value`, which must all be in your hand (2 or 4). */
  | { type: 'soloCut'; player: PlayerId; value: CutValue }
  /** Reveal your red wires (R-reveal): only when every uncut wire you hold is red. */
  | { type: 'revealReds'; player: PlayerId }
  /** Resolve `pending`: index into pending.options. */
  | { type: 'choose'; player: PlayerId; option: number }
  /** Use an equipment card that is not part of a dual cut (R-equipment). */
  | { type: 'useEquipment'; player: PlayerId; use: EquipmentUse };

/** Parameters per equipment card (detector/probe cards are used via dualCut instead). */
export type EquipmentUse =
  | { id: 'mismatchTag'; at: OwnRef }
  | { id: 'matchTag'; at: OwnRef }
  | { id: 'wireSwap'; give: OwnRef; with: PlayerId }
  | { id: 'markerPen'; at: OwnRef }
  | { id: 'fuseRewind' }
  | { id: 'recharge'; seats: PlayerId[] }
  | { id: 'teamPing'; value: number }
  | { id: 'shockAbsorber' }
  | { id: 'handOff'; next: PlayerId };

/** Action without the `player` field — what the UI submits for its own seat. */
export type Intent =
  | { type: 'setupInfo'; wire: OwnRef }
  | { type: 'dualCut'; targets: WireRef[]; value: CutValue; own?: OwnRef; detector?: Detector; value2?: CutValue }
  | { type: 'soloCut'; value: CutValue }
  | { type: 'revealReds' }
  | { type: 'choose'; option: number }
  | { type: 'useEquipment'; use: EquipmentUse };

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
  | 'NOT_ALL_RED'
  | 'NO_SUCH_EQUIPMENT'
  | 'EQUIPMENT_LOCKED'
  | 'EQUIPMENT_USED'
  | 'BAD_EQUIPMENT_USE';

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
  /** Equipment cards with their unlock state (R-equipment). Empty when the setup has none. */
  equipment: (EquipmentCard & { unlocked: boolean })[];
  labels: WireLabel[];
  /** Shock Absorber active for the current seat's turn. */
  stabilized: boolean;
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

/** Result of a host-only table change (size, AI seats). */
export type TableResult = { ok: true } | { ok: false; error: string };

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
   * Number of seats at this table (MIN_PLAYERS..MAX_PLAYERS). onSeats lists only FILLED
   * seats (human or AI); seats with ids 0..tableSize-1 not listed are open.
   * Guests learn it from the host. Optional for old fakes: missing = SESSION_PLAYERS.
   */
  readonly tableSize?: number;
  /** Called immediately with the table size and on every change. Optional for old fakes. */
  onTableSize?(cb: (size: number) => void): () => void;
  /**
   * Host-side only, never while a game is in progress. Change the number of seats.
   * Fails if it would drop a seated human (only empty/AI seats above the new size
   * are removed). A changed size takes effect at the next start().
   */
  setTableSize?(size: number): TableResult;
  /**
   * Host-side only, never while a game is in progress. Put an AI teammate in an open
   * seat (ai = true) or remove an AI from a seat (ai = false). Seat 0 (host) can't be AI.
   */
  setSeatAI?(seat: PlayerId, ai: boolean): TableResult;
  /**
   * Host-side only. Starts a game once EVERY seat 0..tableSize-1 is filled (connected
   * humans or AI), or — once the current game is over — starts a fresh one ("Play again",
   * captain passes to the next seat clockwise). Optional `setup` replaces the setup config.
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
 *   startVsAI(opts: { setup: SetupConfig; players?: number; seed?: number; name?: string; aiDelayMs?: number }): GameSession
 *     – players = table size 2..5 (default 2). Human = seat 0, AI teammates = seats 1..players-1
 *       (named "AI Partner" for 2 players, "AI 1", "AI 2", … otherwise). Starts immediately.
 *       start() = play again. AI seats also answer any PendingChoice addressed to them.
 *   hostOnline(opts: { name: string; setup: SetupConfig; players?: number; seed?: number; kind: TransportKind; code?: string })
 *     : Promise<{ code: string; session: GameSession }>
 *     – table of `players` seats (default 2); host = seat 0, status 'waiting'. Guests take the
 *       lowest open seat; the host may fill open seats with AI (setSeatAI) and resize
 *       (setTableSize) before a game. Host calls session.start() once every seat is filled.
 *       AI seats run in the host's page.
 *   joinOnline(opts: { code: string; name: string; kind: TransportKind }): Promise<GameSession>
 *     – resolves once seated (lowest open seat); rejects if the table is full or started.
 *   Names are trimmed and capped at MAX_NAME_LENGTH; duplicates made unique ("Sam (2)");
 *   empty → "Player <seat+1>".
 *
 * URL params (UI): ?join=CODE, ?seed=N, ?net=broadcast, ?debug=1 → window.__sf =
 *   { session: GameSession, state(): GameState | null, view(): PlayerView | null }.
 */
