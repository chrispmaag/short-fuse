/**
 * Core rules engine: createGame, applyAction, legalIntents.
 *
 * applyAction is pure: it deep-copies the state, applies the action to the
 * copy and returns it. createGame draws all of its randomness from the seeded
 * mulberry32 state (captain, colored wires, deal, equipment); play itself is
 * random-free.
 *
 * Check order (first failing check wins):
 *   GAME_OVER → UNKNOWN_PLAYER →
 *   choose:       NO_PENDING_CHOICE → NOT_YOUR_TURN (not the chooser) → BAD_REF (option)
 *   others:       PENDING_CHOICE → WRONG_PHASE → …
 *   useEquipment: NO_SUCH_EQUIPMENT → EQUIPMENT_LOCKED → EQUIPMENT_USED → NOT_YOUR_TURN (timing) → BAD_EQUIPMENT_USE
 *   dualCut etc.: NOT_YOUR_TURN → action-specific checks
 *
 * Equipment state is optional on GameState (old fixtures): missing
 * equipment/labels = [], missing stabilized = false.
 */
import {
  EQUIPMENT,
  MAX_PLAYERS,
  MIN_PLAYERS,
  detonatorLimit,
  wireValue,
  type Action,
  type CreateGameOptions,
  type CutValue,
  type Detector,
  type EquipmentCard,
  type EquipmentId,
  type EquipmentUse,
  type GameState,
  type InfoToken,
  type Intent,
  type LogEntry,
  type OwnRef,
  type PendingChoice,
  type PlayerId,
  type PlayerState,
  type Result,
  type RuleErrorCode,
  type StandState,
  type Wire,
  type WireLabel,
  type WireRef,
} from './types';
import { nextRandom, seedToState } from './rng';
import { buildWireSet, cloneSetup, dealWires, drawEquipment, validateSetup } from './setup';

type DualCutEntry = Extract<LogEntry, { type: 'dualCut' }>;
type EquipmentEntry = Extract<LogEntry, { type: 'equipment' }>;

// ---------------------------------------------------------------------------
// Copying
// ---------------------------------------------------------------------------

const copyRef = (r: WireRef): WireRef => ({ player: r.player, stand: r.stand, slot: r.slot });
const copyToken = (t: InfoToken): InfoToken => ({ at: copyRef(t.at), value: t.value });

export function cloneLogEntry(e: LogEntry): LogEntry {
  switch (e.type) {
    case 'setupInfo':
      return { ...e, at: copyRef(e.at) };
    case 'dualCut': {
      const c: DualCutEntry = { ...e, targets: e.targets.map(copyRef) };
      if (e.cutTarget) c.cutTarget = copyRef(e.cutTarget);
      if (e.cutOwn) c.cutOwn = copyRef(e.cutOwn);
      if (e.info) c.info = copyToken(e.info);
      if (e.equipment) c.equipment = [...e.equipment];
      return c;
    }
    case 'soloCut':
    case 'revealReds':
      return { ...e, wires: e.wires.map(copyRef) };
    case 'equipment': {
      const c: EquipmentEntry = { ...e };
      if (e.info) c.info = copyToken(e.info);
      if (e.label) c.label = { ...e.label };
      if (e.seats) c.seats = [...e.seats];
      if (e.ping) c.ping = { value: e.ping.value, answers: e.ping.answers.map((a) => [...a]) };
      if (e.swap) {
        c.swap = {
          given: { from: copyRef(e.swap.given.from), to: copyRef(e.swap.given.to) },
          received: { from: copyRef(e.swap.received.from), to: copyRef(e.swap.received.to) },
        };
      }
      return c;
    }
    case 'end':
      return { ...e, outcome: { ...e.outcome } };
  }
}

export function clonePending(p: PendingChoice): PendingChoice {
  const c: PendingChoice = { ...p, options: p.options.map(copyRef) };
  if (p.own) c.own = { stand: p.own.stand, slot: p.own.slot };
  return c;
}

function clonePlayer(p: PlayerState): PlayerState {
  return {
    id: p.id,
    name: p.name,
    scannerUsed: p.scannerUsed,
    stands: p.stands.map((s) => ({ wires: s.wires.map((w) => ({ ...w })), cut: [...s.cut] })),
  };
}

/** Deep copy of a game state (everything is plain data). Optional fields stay absent if absent. */
export function cloneState(s: GameState): GameState {
  const c: GameState = {
    seed: s.seed,
    rng: s.rng,
    setup: cloneSetup(s.setup),
    players: s.players.map(clonePlayer),
    captain: s.captain,
    current: s.current,
    phase: s.phase,
    turn: s.turn,
    mistakes: s.mistakes,
    infoTokens: s.infoTokens.map(copyToken),
    markers: s.markers.map((m) => ({ ...m })),
    setAside: s.setAside.map((w) => ({ ...w })),
    pending: s.pending ? clonePending(s.pending) : null,
    outcome: s.outcome ? { ...s.outcome } : null,
    log: s.log.map(cloneLogEntry),
  };
  if (s.equipment) c.equipment = s.equipment.map((e) => ({ ...e }));
  if (s.labels) c.labels = s.labels.map((l) => ({ ...l }));
  if (s.stabilized !== undefined) c.stabilized = s.stabilized;
  return c;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export function isSeat(state: GameState, p: unknown): p is PlayerId {
  return typeof p === 'number' && Number.isInteger(p) && p >= 0 && p < state.players.length;
}

/** The wire at `ref`, or null if the address does not exist. */
export function wireAt(state: GameState, ref: unknown): Wire | null {
  if (!ref || typeof ref !== 'object') return null;
  const { player, stand, slot } = ref as WireRef;
  if (!isSeat(state, player) || !Number.isInteger(stand) || !Number.isInteger(slot)) return null;
  return state.players[player].stands[stand]?.wires[slot] ?? null;
}

export function isCut(state: GameState, ref: WireRef): boolean {
  return state.players[ref.player].stands[ref.stand].cut[ref.slot];
}

const sameRef = (a: WireRef, b: WireRef): boolean => a.player === b.player && a.stand === b.stand && a.slot === b.slot;

/** Every uncut wire position in a seat's hand, first stand first. */
export function uncutRefs(state: GameState, player: PlayerId): WireRef[] {
  const refs: WireRef[] = [];
  state.players[player].stands.forEach((s, stand) =>
    s.cut.forEach((c, slot) => {
      if (!c) refs.push({ player, stand, slot });
    }),
  );
  return refs;
}

export function hasUncut(state: GameState, player: PlayerId): boolean {
  return state.players[player].stands.some((s) => s.cut.some((c) => !c));
}

/** A legal cut value for this setup: integer 1..blueMax, or 'yellow'. */
export function isCutValue(state: GameState, v: unknown): v is CutValue {
  return v === 'yellow' || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= state.setup.blueMax);
}

/** Uncut wires of `value` in a seat's hand. */
export function uncutOfValue(state: GameState, player: PlayerId, value: CutValue): WireRef[] {
  return uncutRefs(state, player).filter((r) => wireValue(wireAt(state, r)!) === value);
}

/** True once every wire on every stand is cut (R-turn win check). */
export function allCut(state: GameState): boolean {
  return state.players.every((p) => p.stands.every((s) => s.cut.every(Boolean)));
}

/** Next seat clockwise after `from` that still holds an uncut wire (may be `from` itself). */
export function nextSeatWithWires(state: GameState, from: PlayerId): PlayerId {
  const n = state.players.length;
  for (let step = 1; step <= n; step++) {
    const p = ((from + step) % n) as PlayerId;
    if (hasUncut(state, p)) return p;
  }
  return from;
}

function hasBlueUncut(state: GameState, player: PlayerId): boolean {
  return state.players[player].stands.some((s) => s.wires.some((w, i) => w.color === 'blue' && !s.cut[i]));
}

/** Blue wires of value v cut anywhere on the table. */
export function blueCutCount(state: GameState, v: number): number {
  let n = 0;
  for (const p of state.players)
    for (const s of p.stands) s.wires.forEach((w, i) => (n += s.cut[i] && w.color === 'blue' && w.sort === v ? 1 : 0));
  return n;
}

/** R-eq-unlock: at least 2 blue wires of the card's value are cut. */
export function isUnlocked(state: GameState, card: { value: number }): boolean {
  return blueCutCount(state, card.value) >= 2;
}

export const equipmentOf = (s: GameState): EquipmentCard[] => s.equipment ?? [];
export const labelsOf = (s: GameState): WireLabel[] => s.labels ?? [];

/** Attaches a player id to a UI intent. Arrays and refs are copied. */
export function intentToAction(intent: Intent, player: PlayerId): Action {
  switch (intent.type) {
    case 'setupInfo':
      return { type: 'setupInfo', player, wire: intent.wire };
    case 'dualCut': {
      const a: Extract<Action, { type: 'dualCut' }> = {
        type: 'dualCut',
        player,
        targets: Array.isArray(intent.targets) ? [...intent.targets] : intent.targets,
        value: intent.value,
      };
      if (intent.own !== undefined) a.own = intent.own;
      if (intent.detector !== undefined) a.detector = intent.detector;
      if (intent.value2 !== undefined) a.value2 = intent.value2;
      return a;
    }
    case 'soloCut':
      return { type: 'soloCut', player, value: intent.value };
    case 'revealReds':
      return { type: 'revealReds', player };
    case 'choose':
      return { type: 'choose', player, option: intent.option };
    case 'useEquipment':
      return { type: 'useEquipment', player, use: intent.use };
  }
}

// ---------------------------------------------------------------------------
// createGame
// ---------------------------------------------------------------------------

export function createGame(opts: CreateGameOptions): GameState {
  const { names } = opts;
  if (!Array.isArray(names) || names.length < MIN_PLAYERS || names.length > MAX_PLAYERS) {
    throw new RangeError(`A game needs ${MIN_PLAYERS}–${MAX_PLAYERS} players.`);
  }
  const problem = validateSetup(opts.setup);
  if (problem) throw new RangeError(`Invalid setup: ${problem}`);
  const n = names.length;
  let rng = seedToState(opts.seed);

  let captain: PlayerId;
  if (opts.captain !== undefined) {
    if (!Number.isInteger(opts.captain) || opts.captain < 0 || opts.captain >= n) {
      throw new RangeError(`Captain ${String(opts.captain)} is not a seat.`);
    }
    captain = opts.captain;
  } else {
    const [r, next] = nextRandom(rng);
    rng = next;
    captain = Math.min(n - 1, Math.floor(r * n)) as PlayerId;
  }

  const set = buildWireSet(opts.setup, rng);
  const dealt = dealWires(set.inPlay, n, captain, set.rng);
  rng = dealt.rng;
  let equipment: EquipmentCard[] = [];
  if (opts.setup.equipment) {
    const drawn = drawEquipment(n, opts.setup.blueMax, rng);
    equipment = drawn.cards;
    rng = drawn.rng;
  }

  const state: GameState = {
    seed: opts.seed,
    rng,
    setup: cloneSetup(opts.setup),
    players: names.map((name, i) => ({
      id: i as PlayerId,
      name: String(name),
      scannerUsed: false,
      stands: dealt.stands[i].map((wires) => ({ wires, cut: wires.map(() => false) })),
    })),
    captain,
    current: captain,
    phase: 'setup',
    // Turn 0 during the setup phase; play starts at turn 1 (R-setup-info).
    turn: 0,
    mistakes: 0,
    infoTokens: [],
    markers: set.markers,
    setAside: set.setAside,
    pending: null,
    outcome: null,
    log: [],
    equipment,
    labels: [],
    stabilized: false,
  };
  // Seats without a blue wire are skipped; possibly every seat (then play starts at once).
  advanceSetup(state, null);
  return state;
}

/**
 * Moves the setup phase on from `placed` (null = nothing placed yet): the next
 * seat in captain-first clockwise order that holds a blue wire places next; if
 * none is left, play begins (current = captain, turn = 1).
 */
function advanceSetup(state: GameState, placed: PlayerId | null): void {
  const n = state.players.length;
  const startIdx = placed === null ? 0 : ((placed - state.captain + n) % n) + 1;
  for (let i = startIdx; i < n; i++) {
    const p = ((state.captain + i) % n) as PlayerId;
    if (hasBlueUncut(state, p)) {
      state.current = p;
      return;
    }
  }
  state.phase = 'play';
  state.current = state.captain;
  state.turn = 1;
}

// ---------------------------------------------------------------------------
// applyAction
// ---------------------------------------------------------------------------

function fail(code: RuleErrorCode, error: string): Result {
  return { ok: false, code, error };
}

function valueText(v: CutValue): string {
  return v === 'yellow' ? 'yellow' : String(v);
}

export function applyAction(state: GameState, action: Action): Result {
  if (state.phase === 'over') return fail('GAME_OVER', 'The game is over.');
  if (!action || typeof action !== 'object') return fail('BAD_VALUE', 'Malformed action.');
  if (!isSeat(state, action.player)) return fail('UNKNOWN_PLAYER', `Unknown player ${String(action.player)}.`);
  const player = action.player;

  if (action.type === 'choose') {
    const p = state.pending;
    if (!p) return fail('NO_PENDING_CHOICE', 'There is no choice to make.');
    if (p.chooser !== player) return fail('NOT_YOUR_TURN', 'This choice belongs to another player.');
    const o = action.option;
    if (typeof o !== 'number' || !Number.isInteger(o) || o < 0 || o >= p.options.length) {
      return fail('BAD_REF', `Choose an option from 0 to ${p.options.length - 1}.`);
    }
    const s = cloneState(state);
    resolveChoice(s, o);
    return { ok: true, state: s };
  }

  if (state.pending) return fail('PENDING_CHOICE', 'Waiting for a pending choice to be made.');

  switch (action.type) {
    case 'setupInfo':
      return setupInfo(state, player, action.wire);
    case 'useEquipment':
      if (state.phase !== 'play') return fail('WRONG_PHASE', 'Equipment can only be used once play has started.');
      return useEquipment(state, player, action.use);
    case 'dualCut':
    case 'soloCut':
    case 'revealReds': {
      if (state.phase !== 'play') return fail('WRONG_PHASE', 'Cuts are only allowed once play has started.');
      if (state.current !== player) return fail('NOT_YOUR_TURN', 'It is not your turn.');
      if (action.type === 'dualCut') return dualCut(state, player, action);
      if (action.type === 'soloCut') return soloCut(state, player, action.value);
      return revealReds(state, player);
    }
    default:
      return fail('BAD_VALUE', `Unknown action type ${String((action as { type?: unknown }).type)}.`);
  }
}

function setupInfo(state: GameState, player: PlayerId, wire: OwnRef): Result {
  if (state.phase !== 'setup') return fail('WRONG_PHASE', 'Opening info tokens are placed during setup only.');
  if (state.current !== player) return fail('NOT_YOUR_TURN', 'It is not your turn to place an info token.');
  const ref = wire && typeof wire === 'object' ? { player, stand: wire.stand, slot: wire.slot } : null;
  const w = wireAt(state, ref);
  if (!ref || !w) return fail('BAD_REF', 'No such wire in your hand.');
  if (isCut(state, ref)) return fail('ALREADY_CUT', 'That wire is already cut.');
  if (w.color !== 'blue') return fail('NOT_BLUE', 'The opening info token must go on a blue wire.');

  const s = cloneState(state);
  const at = copyRef(ref);
  s.infoTokens.push({ at, value: w.sort });
  s.log.push({ type: 'setupInfo', turn: s.turn, player, at: copyRef(at), value: w.sort });
  advanceSetup(s, player);
  return { ok: true, state: s };
}

/** Checks that a card is on the board, unlocked and unused. Returns the error, or null. */
function cardProblem(state: GameState, id: EquipmentId): Result | null {
  const card = equipmentOf(state).find((c) => c.id === id);
  const name = EQUIPMENT.find((d) => d.id === id)?.name ?? String(id);
  if (!card) return fail('NO_SUCH_EQUIPMENT', `${name} is not on the board.`);
  if (!isUnlocked(state, card)) return fail('EQUIPMENT_LOCKED', `${name} unlocks once two blue ${card.value}s are cut.`);
  if (card.used) return fail('EQUIPMENT_USED', `${name} has already been used.`);
  return null;
}

function spendCard(s: GameState, id: EquipmentId): void {
  const card = equipmentOf(s).find((c) => c.id === id);
  if (card) card.used = true;
}

// ----- dual cut (R-dual, R-detectors) ---------------------------------------

const DETECTORS: readonly Detector[] = ['scanner', 'triple', 'sweep'];

function dualCut(state: GameState, player: PlayerId, action: Extract<Action, { type: 'dualCut' }>): Result {
  const { value, value2, own } = action;
  const rawTargets = action.targets;
  if (!isCutValue(state, value)) return fail('BAD_VALUE', `Name a value from 1 to ${state.setup.blueMax}, or yellow.`);
  if (value2 !== undefined && (!isCutValue(state, value2) || value2 === value)) {
    return fail('BAD_VALUE', 'The Either-Or Probe needs a second, different value.');
  }
  if (action.detector !== undefined && !DETECTORS.includes(action.detector)) return fail('BAD_VALUE', 'Unknown detector.');
  if (!Array.isArray(rawTargets) || rawTargets.length < 1) return fail('BAD_TARGET', 'Pick at least one target wire.');
  // Detector: explicit, or implied by the target count (1 = plain cut, 2 = Dual Scanner).
  const detector: Detector | null = action.detector ?? (rawTargets.length === 1 ? null : rawTargets.length === 2 ? 'scanner' : null);
  const n = rawTargets.length;
  if (
    (detector === null && n !== 1) ||
    (detector === 'scanner' && n !== 2) ||
    (detector === 'triple' && n !== 3)
  ) {
    return fail('BAD_TARGET', 'Wrong number of target wires for this cut.');
  }
  for (const t of rawTargets) if (!wireAt(state, t)) return fail('BAD_REF', 'No such target wire.');
  const targets = rawTargets.map(copyRef);
  if (targets.some((t) => t.player === player)) return fail('BAD_TARGET', 'Targets must be on a teammate’s stand.');
  if (targets.some((t) => t.player !== targets[0].player)) return fail('BAD_TARGET', 'All targets must be in the same teammate’s hand.');
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) if (sameRef(targets[i], targets[j])) return fail('BAD_TARGET', 'Pick different wires.');
  if (targets.some((t) => isCut(state, t))) return fail('ALREADY_CUT', 'That target wire is already cut.');
  if (detector === 'sweep') {
    const st = targets[0].stand;
    const uncut = uncutRefs(state, targets[0].player).filter((r) => r.stand === st).length;
    if (targets.some((t) => t.stand !== st) || n !== uncut) {
      return fail('BAD_TARGET', 'A Stand Sweep points at every uncut wire of one stand.');
    }
  }
  if ((detector === 'triple' || detector === 'sweep') && (value === 'yellow' || value2 === 'yellow')) {
    return fail('BAD_VALUE', 'The Triple Scanner and the Stand Sweep cannot look for yellow.');
  }
  const spent: EquipmentId[] = [];
  if (detector === 'scanner' && state.players[player].scannerUsed) {
    return fail('SCANNER_USED', 'Your Dual Scanner has already been used.');
  }
  if (detector === 'triple') spent.push('tripleScanner');
  if (detector === 'sweep') spent.push('standSweep');
  if (value2 !== undefined) spent.push('eitherOrProbe');
  for (const id of spent) {
    const problem = cardProblem(state, id);
    if (problem) return problem;
  }
  for (const v of value2 === undefined ? [value] : [value, value2]) {
    if (uncutOfValue(state, player, v).length === 0) return fail('VALUE_NOT_IN_HAND', `You hold no uncut ${valueText(v)} wire.`);
  }
  let ownRef: OwnRef | undefined;
  if (own !== undefined) {
    const r = own && typeof own === 'object' ? { player, stand: own.stand, slot: own.slot } : null;
    const w = wireAt(state, r);
    if (!r || !w) return fail('BAD_REF', 'No such wire in your hand.');
    // R-reveal-choice: an `own` that is cut or not of the matched value is ignored (see settleMatch).
    ownRef = { stand: r.stand, slot: r.slot };
  }

  const s = cloneState(state);
  const limit = detonatorLimit(s.players.length);
  const entry: DualCutEntry = { type: 'dualCut', turn: s.turn, player, targets: targets.map(copyRef), value, success: false, mistakes: s.mistakes };
  if (value2 !== undefined) entry.value2 = value2;
  if (detector) entry.detector = detector;
  if (spent.length > 0) entry.equipment = [...spent];
  s.log.push(entry);
  if (detector === 'scanner') s.players[player].scannerUsed = true;
  for (const id of spent) spendCard(s, id);

  const valueOf = (r: WireRef) => wireValue(wireAt(s, r)!);
  const matches = targets.filter((t) => valueOf(t) === value || (value2 !== undefined && valueOf(t) === value2));

  if (matches.length === 1) {
    return { ok: true, state: settleMatch(s, entry, matches[0], player, ownRef) };
  }
  if (matches.length >= 2) {
    entry.success = true;
    const pending: PendingChoice = { kind: 'scannerCut', chooser: targets[0].player, actor: player, options: matches.map(copyRef), value };
    if (value2 !== undefined) pending.value2 = value2;
    if (ownRef) pending.own = ownRef;
    s.pending = pending;
    return { ok: true, state: s };
  }

  // No match.
  const nonRed = targets.filter((t) => valueOf(t) !== 'red');
  const infoChoice = (): GameState => {
    const pending: PendingChoice = { kind: 'scannerInfo', chooser: targets[0].player, actor: player, options: nonRed.map(copyRef), value };
    if (value2 !== undefined) pending.value2 = value2;
    s.pending = pending;
    return s;
  };
  if (s.stabilized) {
    // Shock Absorber: no mistake, no explosion; reds stay hidden.
    entry.stabilized = true;
    if (nonRed.length === 1) entry.info = placeInfo(s, nonRed[0]);
    if (nonRed.length >= 2) return { ok: true, state: infoChoice() };
    return { ok: true, state: endOfAction(s) };
  }
  if (targets.length === 1) {
    if (nonRed.length === 0) {
      // The red wire was cut: it lies face-up and the bomb explodes.
      cutWire(s, targets[0]);
      entry.red = true;
      return { ok: true, state: lose(s, 'red') };
    }
    s.mistakes++;
    entry.mistakes = s.mistakes;
    entry.info = placeInfo(s, targets[0]);
    if (s.mistakes >= limit) return { ok: true, state: lose(s, 'detonator') };
    return { ok: true, state: endOfAction(s) };
  }
  s.mistakes++;
  entry.mistakes = s.mistakes;
  if (s.mistakes >= limit) return { ok: true, state: lose(s, 'detonator') };
  if (nonRed.length === 0) {
    for (const t of targets) cutWire(s, t);
    entry.red = true;
    return { ok: true, state: lose(s, 'red') };
  }
  if (nonRed.length === 1) {
    entry.info = placeInfo(s, nonRed[0]);
    return { ok: true, state: endOfAction(s) };
  }
  return { ok: true, state: infoChoice() };
}

function cutWire(s: GameState, r: WireRef): void {
  s.players[r.player].stands[r.stand].cut[r.slot] = true;
}

/**
 * R-reveal-choice (ruling 20): the target wire matched value M. Cut it, then the
 * actor's wire of value M: their named `own` if it is one of their uncut M wires,
 * else the only one, else ask the actor (pending ownCut). Ends the action unless
 * a choice is pending. Mutates and returns `s`.
 */
function settleMatch(s: GameState, entry: DualCutEntry, target: WireRef, actor: PlayerId, own: OwnRef | undefined): GameState {
  const m = wireValue(wireAt(s, target)!) as CutValue;
  cutWire(s, target);
  entry.success = true;
  entry.cutTarget = copyRef(target);
  const options = uncutOfValue(s, actor, m);
  const named = own ? options.find((r) => r.stand === own.stand && r.slot === own.slot) : undefined;
  const pick = named ?? (options.length === 1 ? options[0] : undefined);
  if (pick || options.length === 0) {
    if (pick) {
      cutWire(s, pick);
      entry.cutOwn = copyRef(pick);
    }
    return endOfAction(s);
  }
  s.pending = { kind: 'ownCut', chooser: actor, actor, options: options.map(copyRef), value: m };
  return s;
}

/** Puts an info token showing the wire's true value on `r` (never red). */
function placeInfo(s: GameState, r: WireRef): InfoToken {
  const v = wireValue(wireAt(s, r)!);
  if (v === 'red') throw new Error('Info tokens never go on red wires');
  const token: InfoToken = { at: copyRef(r), value: v };
  s.infoTokens.push(token);
  return copyToken(token);
}

function lastEntry<T extends LogEntry['type']>(s: GameState, type: T, pred: (e: Extract<LogEntry, { type: T }>) => boolean = () => true) {
  for (let i = s.log.length - 1; i >= 0; i--) {
    const e = s.log[i];
    if (e.type === type && pred(e as Extract<LogEntry, { type: T }>)) return e as Extract<LogEntry, { type: T }>;
  }
  throw new Error(`No ${type} log entry`);
}

function resolveChoice(s: GameState, option: number): void {
  const p = s.pending!;
  const chosen = copyRef(p.options[option]);
  s.pending = null;
  if (p.kind === 'swapGive') {
    const entry = lastEntry(s, 'equipment', (e) => e.id === 'wireSwap');
    entry.swap = swapWires(s, { player: p.actor, stand: p.own!.stand, slot: p.own!.slot }, chosen);
    return; // a swap does not end anyone's turn
  }
  // The dualCut entry was logged when the cut was made; fill in the outcome.
  const entry = lastEntry(s, 'dualCut');
  if (p.kind === 'scannerCut') {
    settleMatch(s, entry, chosen, p.actor, p.own);
    return;
  }
  if (p.kind === 'ownCut') {
    cutWire(s, chosen);
    entry.cutOwn = copyRef(chosen);
  } else {
    entry.info = placeInfo(s, chosen);
  }
  endOfAction(s);
}

// ----- solo / reveal ---------------------------------------------------------

function soloCut(state: GameState, player: PlayerId, value: CutValue): Result {
  if (!isCutValue(state, value)) return fail('BAD_VALUE', `Name a value from 1 to ${state.setup.blueMax}, or yellow.`);
  const mine = uncutOfValue(state, player, value);
  if (mine.length === 0) return fail('VALUE_NOT_IN_HAND', `You hold no uncut ${valueText(value)} wire.`);
  const elsewhere = state.players.some((p) => p.id !== player && uncutOfValue(state, p.id, value).length > 0);
  if (elsewhere || (mine.length !== 2 && mine.length !== 4)) {
    return fail('SOLO_NOT_ALLOWED', `A solo cut needs every remaining ${valueText(value)} wire (2 or 4) in your hand.`);
  }
  const s = cloneState(state);
  for (const r of mine) cutWire(s, r);
  s.log.push({ type: 'soloCut', turn: s.turn, player, value, wires: mine.map(copyRef) });
  return { ok: true, state: endOfAction(s) };
}

function revealReds(state: GameState, player: PlayerId): Result {
  const refs = uncutRefs(state, player);
  if (refs.length === 0 || refs.some((r) => wireAt(state, r)!.color !== 'red')) {
    return fail('NOT_ALL_RED', 'You can only reveal when every uncut wire you hold is red.');
  }
  const s = cloneState(state);
  for (const r of refs) cutWire(s, r);
  s.log.push({ type: 'revealReds', turn: s.turn, player, wires: refs.map(copyRef) });
  return { ok: true, state: endOfAction(s) };
}

// ----- equipment (R-equipment) ----------------------------------------------

const badUse = (error: string): Result => fail('BAD_EQUIPMENT_USE', error);

/** An own-hand ref from untrusted input, or null. */
function ownRef(state: GameState, player: PlayerId, at: unknown): WireRef | null {
  if (!at || typeof at !== 'object') return null;
  const r = { player, stand: (at as OwnRef).stand, slot: (at as OwnRef).slot };
  return wireAt(state, r) ? r : null;
}

function useEquipment(state: GameState, player: PlayerId, use: EquipmentUse): Result {
  const id = use && typeof use === 'object' ? (use as { id?: unknown }).id : undefined;
  const def = EQUIPMENT.find((d) => d.id === id);
  if (!def) return fail('NO_SUCH_EQUIPMENT', 'No such equipment card.');
  const problem = cardProblem(state, def.id);
  if (problem) return problem;
  if (def.timing !== 'anytime' && state.current !== player) return fail('NOT_YOUR_TURN', `${def.name} can only be used on your turn.`);
  if (def.id === 'tripleScanner' || def.id === 'standSweep' || def.id === 'eitherOrProbe') {
    return badUse(`${def.name} is used as part of a dual cut.`);
  }

  const s = cloneState(state);
  const entry: EquipmentEntry = { type: 'equipment', turn: s.turn, player, id: def.id };
  const done = (): Result => {
    spendCard(s, def.id);
    s.log.push(entry);
    return { ok: true, state: s };
  };
  const u = use as EquipmentUse;

  switch (u.id) {
    case 'matchTag':
    case 'mismatchTag': {
      const left = ownRef(state, player, u.at);
      const right = left ? { ...left, slot: left.slot + 1 } : null;
      if (!left || !right || !wireAt(state, right)) return badUse('Point at the left wire of two neighbouring wires on your own stand.');
      if (isCut(state, left) && isCut(state, right)) return badUse('At most one of the two wires may be cut.');
      const same = wireValue(wireAt(state, left)!) === wireValue(wireAt(state, right)!);
      if (u.id === 'matchTag' && !same) return badUse('A Match Tag needs two wires of the same value.');
      if (u.id === 'mismatchTag' && same) return badUse('A Mismatch Tag needs two wires of different values.');
      if (labelsOf(state).some((l) => l.player === player && l.stand === left.stand && l.slot === left.slot)) {
        return badUse('Those two wires already carry a tag.');
      }
      const label: WireLabel = { kind: u.id === 'matchTag' ? 'equal' : 'notEqual', player, stand: left.stand, slot: left.slot };
      s.labels = [...labelsOf(s), label];
      entry.label = { ...label };
      return done();
    }
    case 'markerPen': {
      const r = ownRef(state, player, u.at);
      if (!r || isCut(state, r) || wireAt(state, r)!.color !== 'blue') return badUse('Point at one of your own uncut blue wires.');
      entry.info = placeInfo(s, r);
      return done();
    }
    case 'fuseRewind':
      if (state.mistakes < 1) return badUse('There is no mistake to take back.');
      s.mistakes--;
      entry.mistakes = s.mistakes;
      return done();
    case 'recharge': {
      const seats = u.seats;
      if (
        !Array.isArray(seats) ||
        seats.length < 1 ||
        seats.length > 2 ||
        new Set(seats).size !== seats.length ||
        seats.some((p) => !isSeat(state, p) || !state.players[p].scannerUsed)
      ) {
        return badUse('Choose one or two different players whose Dual Scanner is spent.');
      }
      for (const p of seats) s.players[p].scannerUsed = false;
      entry.seats = [...seats];
      return done();
    }
    case 'teamPing': {
      const v = u.value;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > state.setup.blueMax) {
        return badUse(`Name a number from 1 to ${state.setup.blueMax}.`);
      }
      const answers = state.players.map((p) => p.stands.map((st) => st.wires.some((w, i) => !st.cut[i] && w.color === 'blue' && w.sort === v)));
      entry.ping = { value: v, answers };
      return done();
    }
    case 'shockAbsorber':
      if (state.stabilized) return badUse('The Shock Absorber is already active.');
      s.stabilized = true;
      return done();
    case 'handOff': {
      const next = u.next;
      if (!isSeat(state, next) || next === player || !hasUncut(state, next)) {
        return badUse('Hand off to a teammate who still has uncut wires.');
      }
      entry.next = next;
      spendCard(s, def.id);
      s.log.push(entry);
      s.current = next;
      s.turn++;
      if (s.stabilized) s.stabilized = false;
      return { ok: true, state: s };
    }
    case 'wireSwap': {
      const give = ownRef(state, player, u.give);
      if (!give || isCut(state, give)) return badUse('Pick one of your own uncut wires to give.');
      const mate = u.with;
      if (!isSeat(state, mate) || mate === player || !hasUncut(state, mate)) {
        return badUse('Swap with a teammate who still has uncut wires.');
      }
      s.pending = {
        kind: 'swapGive',
        chooser: mate,
        actor: player,
        options: uncutRefs(state, mate),
        value: 0,
        own: { stand: give.stand, slot: give.slot },
      };
      return done();
    }
    default:
      return badUse('Unknown equipment use.');
  }
}

/**
 * Removes the wire at `removeIdx` from a stand and sorts `incoming` (uncut)
 * into it, after any equal sort keys. Returns where it went and how old slot
 * indices map to new ones (null for the removed wire).
 */
function reinsert(stand: StandState, removeIdx: number, incoming: Wire): { at: number; map: (old: number) => number | null } {
  const wires = stand.wires.filter((_, i) => i !== removeIdx);
  const cut = stand.cut.filter((_, i) => i !== removeIdx);
  let at = 0;
  while (at < wires.length && wires[at].sort <= incoming.sort) at++;
  wires.splice(at, 0, { ...incoming });
  cut.splice(at, 0, false);
  stand.wires = wires;
  stand.cut = cut;
  return {
    at,
    map: (old) => {
      if (old === removeIdx) return null;
      const j = old < removeIdx ? old : old - 1;
      return j < at ? j : j + 1;
    },
  };
}

/** R-eq-wireSwap: trades wire `a` (actor) and `b` (teammate); remaps tokens and labels. Returns the log record. */
function swapWires(s: GameState, a: WireRef, b: WireRef): NonNullable<EquipmentEntry['swap']> {
  const standA = s.players[a.player].stands[a.stand];
  const standB = s.players[b.player].stands[b.stand];
  const wa = standA.wires[a.slot];
  const wb = standB.wires[b.slot];
  const ra = reinsert(standA, a.slot, wb);
  const rb = reinsert(standB, b.slot, wa);
  const remap = (player: PlayerId, stand: number, slot: number): number | null => {
    if (player === a.player && stand === a.stand) return ra.map(slot);
    if (player === b.player && stand === b.stand) return rb.map(slot);
    return slot;
  };
  s.infoTokens = s.infoTokens.flatMap((t) => {
    const slot = remap(t.at.player, t.at.stand, t.at.slot);
    return slot === null ? [] : [{ at: { ...t.at, slot }, value: t.value }];
  });
  s.labels = labelsOf(s).flatMap((l) => {
    const left = remap(l.player, l.stand, l.slot);
    const right = remap(l.player, l.stand, l.slot + 1);
    return left === null || right === null || right !== left + 1 ? [] : [{ ...l, slot: left }];
  });
  return {
    given: { from: copyRef(a), to: { player: b.player, stand: b.stand, slot: rb.at } },
    received: { from: copyRef(b), to: { player: a.player, stand: a.stand, slot: ra.at } },
  };
}

// ----- turn flow -------------------------------------------------------------

/** R-turn: win check, else pass the turn clockwise to the next seat with uncut wires. Mutates and returns `s`. */
function endOfAction(s: GameState): GameState {
  if (s.stabilized) s.stabilized = false;
  if (allCut(s)) {
    s.phase = 'over';
    s.outcome = { result: 'win' };
    s.log.push({ type: 'end', turn: s.turn, outcome: { result: 'win' } });
    return s;
  }
  s.current = nextSeatWithWires(s, s.current);
  s.turn++;
  return s;
}

function lose(s: GameState, reason: 'red' | 'detonator'): GameState {
  s.phase = 'over';
  s.pending = null;
  if (s.stabilized) s.stabilized = false;
  s.outcome = { result: 'lose', reason };
  s.log.push({ type: 'end', turn: s.turn, outcome: { result: 'lose', reason } });
  return s;
}

// ---------------------------------------------------------------------------
// legalIntents
// ---------------------------------------------------------------------------

/**
 * Every legal intent for `player` right now, kept bounded:
 *   - dual cuts with a single target, no detector, no probe and no `own`;
 *   - useEquipment for every usable card: tags per valid pair, markerPen per
 *     blue wire, wireSwap per (give, teammate), recharge per valid seat set,
 *     teamPing once per value, handOff per teammate.
 * Detector (scanner/triple/sweep) and Either-Or Probe cuts are not enumerated.
 */
export function legalIntents(state: GameState, player: PlayerId): Intent[] {
  if (state.phase === 'over' || !isSeat(state, player)) return [];
  if (state.pending) {
    return state.pending.chooser === player ? state.pending.options.map((_, option) => ({ type: 'choose', option })) : [];
  }
  const mine = uncutRefs(state, player);
  if (state.phase === 'setup') {
    if (state.current !== player) return [];
    return mine
      .filter((r) => wireAt(state, r)!.color === 'blue')
      .map((r) => ({ type: 'setupInfo', wire: { stand: r.stand, slot: r.slot } }));
  }

  const intents: Intent[] = [];
  if (state.current === player) {
    const values: CutValue[] = [];
    for (const r of mine) {
      const v = wireValue(wireAt(state, r)!);
      if (v !== 'red' && !values.includes(v)) values.push(v);
    }
    const targets = state.players.filter((p) => p.id !== player).flatMap((p) => uncutRefs(state, p.id));
    for (const value of values) for (const t of targets) intents.push({ type: 'dualCut', targets: [t], value });
    for (const value of values) if (soloCut(state, player, value).ok) intents.push({ type: 'soloCut', value });
    if (mine.length > 0 && values.length === 0) intents.push({ type: 'revealReds' });
  }
  for (const use of equipmentUses(state, player)) intents.push({ type: 'useEquipment', use });
  return intents;
}

/** Candidate equipment uses for a seat (filtered through applyAction, so all are legal). */
function equipmentUses(state: GameState, player: PlayerId): EquipmentUse[] {
  const out: EquipmentUse[] = [];
  const me = state.players[player];
  for (const card of equipmentOf(state)) {
    if (card.used || !isUnlocked(state, card)) continue;
    const cands: EquipmentUse[] = [];
    switch (card.id) {
      case 'matchTag':
      case 'mismatchTag':
        me.stands.forEach((st, stand) => {
          for (let slot = 0; slot + 1 < st.wires.length; slot++) cands.push({ id: card.id as 'matchTag', at: { stand, slot } });
        });
        break;
      case 'markerPen':
        for (const r of uncutRefs(state, player)) cands.push({ id: 'markerPen', at: { stand: r.stand, slot: r.slot } });
        break;
      case 'wireSwap':
        for (const r of uncutRefs(state, player))
          for (const p of state.players) if (p.id !== player) cands.push({ id: 'wireSwap', give: { stand: r.stand, slot: r.slot }, with: p.id });
        break;
      case 'fuseRewind':
        cands.push({ id: 'fuseRewind' });
        break;
      case 'recharge': {
        const spent = state.players.filter((p) => p.scannerUsed).map((p) => p.id);
        for (const a of spent) cands.push({ id: 'recharge', seats: [a] });
        for (let i = 0; i < spent.length; i++)
          for (let j = i + 1; j < spent.length; j++) cands.push({ id: 'recharge', seats: [spent[i], spent[j]] });
        break;
      }
      case 'teamPing':
        for (let v = 1; v <= state.setup.blueMax; v++) cands.push({ id: 'teamPing', value: v });
        break;
      case 'shockAbsorber':
        cands.push({ id: 'shockAbsorber' });
        break;
      case 'handOff':
        for (const p of state.players) if (p.id !== player) cands.push({ id: 'handOff', next: p.id });
        break;
      default:
        break; // detector / probe cards are part of a dual cut
    }
    for (const use of cands) if (useEquipment(state, player, use).ok) out.push(use);
  }
  return out;
}
