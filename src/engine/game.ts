/**
 * Core rules engine: createGame, applyAction, legalIntents.
 *
 * applyAction is pure: it deep-copies the state, applies the action to the
 * copy and returns it. createGame draws all of its randomness from the seeded
 * mulberry32 state (captain, colored wires, deal); play itself is random-free.
 *
 * Check order (first failing check wins):
 *   GAME_OVER → UNKNOWN_PLAYER →
 *   choose:  NO_PENDING_CHOICE → NOT_YOUR_TURN (not the chooser) → BAD_REF (option)
 *   others:  PENDING_CHOICE → WRONG_PHASE → NOT_YOUR_TURN → action-specific checks
 */
import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  detonatorLimit,
  wireValue,
  type Action,
  type CreateGameOptions,
  type CutValue,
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
  type Wire,
  type WireRef,
} from './types';
import { nextRandom, seedToState } from './rng';
import { buildWireSet, cloneSetup, dealWires, validateSetup } from './setup';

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
      const c: LogEntry = { ...e, targets: e.targets.map(copyRef) };
      if (e.cutTarget) c.cutTarget = copyRef(e.cutTarget);
      if (e.cutOwn) c.cutOwn = copyRef(e.cutOwn);
      if (e.info) c.info = copyToken(e.info);
      return c;
    }
    case 'soloCut':
    case 'revealReds':
      return { ...e, wires: e.wires.map(copyRef) };
    case 'end':
      return { ...e, outcome: { ...e.outcome } };
  }
}

export function clonePending(p: PendingChoice): PendingChoice {
  return { ...p, options: [copyRef(p.options[0]), copyRef(p.options[1])] };
}

function clonePlayer(p: PlayerState): PlayerState {
  return {
    id: p.id,
    name: p.name,
    scannerUsed: p.scannerUsed,
    stands: p.stands.map((s) => ({ wires: s.wires.map((w) => ({ ...w })), cut: [...s.cut] })),
  };
}

/** Deep copy of a game state (everything is plain data). */
export function cloneState(s: GameState): GameState {
  return {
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

/** Attaches a player id to a UI intent. Arrays and refs are copied. */
export function intentToAction(intent: Intent, player: PlayerId): Action {
  switch (intent.type) {
    case 'setupInfo':
      return { type: 'setupInfo', player, wire: intent.wire };
    case 'dualCut': {
      const a: Action = {
        type: 'dualCut',
        player,
        targets: Array.isArray(intent.targets) ? [...intent.targets] : intent.targets,
        value: intent.value,
      };
      if (intent.own !== undefined) a.own = intent.own;
      return a;
    }
    case 'soloCut':
      return { type: 'soloCut', player, value: intent.value };
    case 'revealReds':
      return { type: 'revealReds', player };
    case 'choose':
      return { type: 'choose', player, option: intent.option };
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

  const state: GameState = {
    seed: opts.seed,
    rng: dealt.rng,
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
  const startIdx = placed === null ? 0 : (placed - state.captain + n) % n + 1;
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
    if (!state.pending) return fail('NO_PENDING_CHOICE', 'There is no choice to make.');
    if (state.pending.chooser !== player) return fail('NOT_YOUR_TURN', 'This choice belongs to another player.');
    if (action.option !== 0 && action.option !== 1) return fail('BAD_REF', 'Choose option 0 or 1.');
    const s = cloneState(state);
    resolveChoice(s, action.option);
    return { ok: true, state: s };
  }

  if (state.pending) return fail('PENDING_CHOICE', 'Waiting for a pending choice to be made.');

  switch (action.type) {
    case 'setupInfo':
      return setupInfo(state, player, action.wire);
    case 'dualCut':
    case 'soloCut':
    case 'revealReds': {
      if (state.phase !== 'play') return fail('WRONG_PHASE', 'Cuts are only allowed once play has started.');
      if (state.current !== player) return fail('NOT_YOUR_TURN', 'It is not your turn.');
      if (action.type === 'dualCut') return dualCut(state, player, action.targets, action.value, action.own);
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

function dualCut(state: GameState, player: PlayerId, rawTargets: WireRef[], value: CutValue, own?: OwnRef): Result {
  if (!isCutValue(state, value)) {
    return fail('BAD_VALUE', `Name a value from 1 to ${state.setup.blueMax}, or yellow.`);
  }
  if (!Array.isArray(rawTargets) || rawTargets.length < 1 || rawTargets.length > 2) {
    return fail('BAD_TARGET', 'Pick one target wire (or two with the Dual Scanner).');
  }
  for (const t of rawTargets) if (!wireAt(state, t)) return fail('BAD_REF', 'No such target wire.');
  const targets = rawTargets.map(copyRef);
  if (targets.some((t) => t.player === player)) return fail('BAD_TARGET', 'Targets must be on a teammate’s stand.');
  if (targets.length === 2) {
    const [a, b] = targets;
    if (a.player !== b.player) return fail('BAD_TARGET', 'Both scanner targets must be in the same teammate’s hand.');
    if (a.stand === b.stand && a.slot === b.slot) return fail('BAD_TARGET', 'Pick two different wires.');
  }
  if (targets.some((t) => isCut(state, t))) return fail('ALREADY_CUT', 'That target wire is already cut.');
  if (targets.length === 2 && state.players[player].scannerUsed) {
    return fail('SCANNER_USED', 'Your Dual Scanner has already been used.');
  }
  const mine = uncutOfValue(state, player, value);
  if (mine.length === 0) return fail('VALUE_NOT_IN_HAND', `You hold no uncut ${valueText(value)} wire.`);
  let ownRef = mine[0];
  if (own !== undefined) {
    const r = own && typeof own === 'object' ? { player, stand: own.stand, slot: own.slot } : null;
    const w = wireAt(state, r);
    if (!r || !w) return fail('BAD_REF', 'No such wire in your hand.');
    if (isCut(state, r)) return fail('ALREADY_CUT', 'That wire of yours is already cut.');
    if (wireValue(w) !== value) return fail('BAD_REF', `That wire of yours is not a ${valueText(value)}.`);
    ownRef = r;
  }

  const s = cloneState(state);
  const limit = detonatorLimit(s.players.length);
  const entry: Extract<LogEntry, { type: 'dualCut' }> = {
    type: 'dualCut',
    turn: s.turn,
    player,
    targets: targets.map(copyRef),
    value,
    success: false,
    mistakes: s.mistakes,
  };
  s.log.push(entry);
  const valueOf = (r: WireRef): ReturnType<typeof wireValue> => wireValue(wireAt(s, r)!);

  if (targets.length === 2) {
    s.players[player].scannerUsed = true;
    const matches = targets.filter((t) => valueOf(t) === value);
    if (matches.length === 2) {
      // Both match: the actor's wire is cut now; the teammate picks which target goes (R-scanner).
      entry.success = true;
      cutWire(s, ownRef);
      entry.cutOwn = copyRef(ownRef);
      s.pending = { kind: 'scannerCut', chooser: targets[0].player, actor: player, options: [targets[0], targets[1]], value };
      return { ok: true, state: s };
    }
    if (matches.length === 1) {
      succeed(s, entry, matches[0], ownRef);
      return { ok: true, state: endOfAction(s) };
    }
    // Neither matches.
    s.mistakes++;
    entry.mistakes = s.mistakes;
    if (s.mistakes >= limit) return { ok: true, state: lose(s, 'detonator') };
    const reds = targets.filter((t) => valueOf(t) === 'red');
    if (reds.length === 2) {
      for (const t of targets) cutWire(s, t);
      entry.red = true;
      return { ok: true, state: lose(s, 'red') };
    }
    if (reds.length === 1) {
      const other = targets.find((t) => valueOf(t) !== 'red')!;
      entry.info = placeInfo(s, other);
      return { ok: true, state: endOfAction(s) };
    }
    s.pending = { kind: 'scannerInfo', chooser: targets[0].player, actor: player, options: [targets[0], targets[1]], value };
    return { ok: true, state: s };
  }

  const target = targets[0];
  const tv = valueOf(target);
  if (tv === value) {
    succeed(s, entry, target, ownRef);
    return { ok: true, state: endOfAction(s) };
  }
  if (tv === 'red') {
    // The red wire was cut: it lies face-up and the bomb explodes.
    cutWire(s, target);
    entry.red = true;
    return { ok: true, state: lose(s, 'red') };
  }
  s.mistakes++;
  entry.mistakes = s.mistakes;
  entry.info = placeInfo(s, target);
  if (s.mistakes >= limit) return { ok: true, state: lose(s, 'detonator') };
  return { ok: true, state: endOfAction(s) };
}

function cutWire(s: GameState, r: WireRef): void {
  s.players[r.player].stands[r.stand].cut[r.slot] = true;
}

function succeed(s: GameState, entry: Extract<LogEntry, { type: 'dualCut' }>, target: WireRef, own: WireRef): void {
  cutWire(s, target);
  cutWire(s, own);
  entry.success = true;
  entry.cutTarget = copyRef(target);
  entry.cutOwn = copyRef(own);
}

/** Puts an info token showing the wire's true value on `r` (never red). */
function placeInfo(s: GameState, r: WireRef): InfoToken {
  const v = wireValue(wireAt(s, r)!);
  if (v === 'red') throw new Error('Info tokens never go on red wires');
  const token: InfoToken = { at: copyRef(r), value: v };
  s.infoTokens.push(token);
  return copyToken(token);
}

function resolveChoice(s: GameState, option: 0 | 1): void {
  const p = s.pending!;
  const chosen = copyRef(p.options[option]);
  s.pending = null;
  // The dualCut entry for the scanner use was logged when it was made; fill in the outcome.
  const entry = [...s.log].reverse().find((e) => e.type === 'dualCut') as Extract<LogEntry, { type: 'dualCut' }>;
  if (p.kind === 'scannerCut') {
    cutWire(s, chosen);
    entry.cutTarget = copyRef(chosen);
  } else {
    entry.info = placeInfo(s, chosen);
  }
  endOfAction(s);
}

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

/** R-turn: win check, else pass the turn clockwise to the next seat with uncut wires. Mutates and returns `s`. */
function endOfAction(s: GameState): GameState {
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
  s.outcome = { result: 'lose', reason };
  s.log.push({ type: 'end', turn: s.turn, outcome: { result: 'lose', reason } });
  return s;
}

// ---------------------------------------------------------------------------
// legalIntents
// ---------------------------------------------------------------------------

/**
 * Every legal intent for `player` right now. Dual cuts are listed with a
 * single target and without `own` (the Dual Scanner variants are not enumerated).
 */
export function legalIntents(state: GameState, player: PlayerId): Intent[] {
  if (state.phase === 'over' || !isSeat(state, player)) return [];
  if (state.pending) {
    return state.pending.chooser === player
      ? [
          { type: 'choose', option: 0 },
          { type: 'choose', option: 1 },
        ]
      : [];
  }
  if (state.current !== player) return [];
  const mine = uncutRefs(state, player);
  if (state.phase === 'setup') {
    return mine
      .filter((r) => wireAt(state, r)!.color === 'blue')
      .map((r) => ({ type: 'setupInfo', wire: { stand: r.stand, slot: r.slot } }));
  }

  const intents: Intent[] = [];
  const values: CutValue[] = [];
  for (const r of mine) {
    const v = wireValue(wireAt(state, r)!);
    if (v !== 'red' && !values.includes(v)) values.push(v);
  }
  const targets = state.players.filter((p) => p.id !== player).flatMap((p) => uncutRefs(state, p.id));
  for (const value of values) for (const t of targets) intents.push({ type: 'dualCut', targets: [t], value });
  for (const value of values) {
    if (soloCut(state, player, value).ok) intents.push({ type: 'soloCut', value });
  }
  if (mine.length > 0 && values.length === 0) intents.push({ type: 'revealReds' });
  return intents;
}
