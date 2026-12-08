/**
 * Shared helpers for the rules conformance suite (docs/RULES.md).
 *
 * Only the public engine API is imported. GameState is a plain object, so
 * `buildState` hand-crafts exact tables (stands, captain, phase, mistakes,
 * tokens, scanner use, pending choice) to test each rule precisely.
 *
 * Wire shorthand used throughout the suite:
 *   '7'   blue 7            '7*'  blue 7, already cut
 *   'y3'  yellow kind 3 (sort 3.1)
 *   'r9'  red kind 9 (sort 9.5)
 */
import { expect } from 'vitest';
import { applyAction, createGame, legalIntents } from '../../src/engine/game';
import type {
  Action,
  ColorMarker,
  EquipmentId,
  EquipmentUse,
  WireLabel,
  CutValue,
  GameState,
  InfoToken,
  Intent,
  PendingChoice,
  Phase,
  PlayerId,
  RuleErrorCode,
  SetupConfig,
  Wire,
  WireRef,
} from '../../src/engine/types';
import { EQUIPMENT, PRESETS } from '../../src/engine/types';

// ---------------------------------------------------------------------------
// Independent oracle (R-wires, R-values)
// ---------------------------------------------------------------------------

export function parseWire(code: string): { wire: Wire; cut: boolean } {
  const cut = code.endsWith('*');
  const c = cut ? code.slice(0, -1) : code;
  if (c.startsWith('y')) return { wire: { color: 'yellow', sort: Number(c.slice(1)) + 0.1 }, cut };
  if (c.startsWith('r')) return { wire: { color: 'red', sort: Number(c.slice(1)) + 0.5 }, cut };
  return { wire: { color: 'blue', sort: Number(c) }, cut };
}

/** Play value per R-values (independent of the engine's wireValue). */
export function valueOf(w: Wire): number | 'yellow' | 'red' {
  if (w.color === 'blue') return w.sort;
  return w.color;
}

export const NAMES = ['Ann', 'Bob', 'Cy', 'Di', 'Eve'];
export const namesFor = (n: number): string[] => NAMES.slice(0, n);
export const seats = (n: number): PlayerId[] => Array.from({ length: n }, (_, i) => i as PlayerId);

export function setupOf(id: string): SetupConfig {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`no preset ${id}`);
  return p.setup;
}

export function newGame(opts: { seed?: number; players?: number; preset?: string; captain?: PlayerId } = {}): GameState {
  return createGame({
    seed: opts.seed ?? 1,
    names: namesFor(opts.players ?? 2),
    setup: setupOf(opts.preset ?? 'standard'),
    ...(opts.captain !== undefined ? { captain: opts.captain } : {}),
  });
}

// ---------------------------------------------------------------------------
// Hand-built states
// ---------------------------------------------------------------------------

export interface Fixture {
  /** stands[seat][stand] = wire codes in slot order (must already be ascending). */
  stands: string[][][];
  captain?: PlayerId;
  current?: PlayerId;
  phase?: Phase;
  turn?: number;
  mistakes?: number;
  infoTokens?: InfoToken[];
  /** Seats whose Dual Scanner is already used. */
  scannerUsed?: PlayerId[];
  pending?: PendingChoice | null;
  /** Default: blueMax 12, red/yellow inPlay = drawn = count on the stands. */
  setup?: SetupConfig;
  setAside?: string[];
  seed?: number;
  /** Equipment cards on the board ('id' = unused, '!id' = already used). */
  equipment?: string[];
  /**
   * Blue values to unlock: adds one extra, fully cut stand to the LAST seat holding
   * two cut copies of each value (existing refs are unaffected).
   */
  unlock?: number[];
  labels?: WireLabel[];
  stabilized?: boolean;
}

export function eqValue(id: EquipmentId): number {
  const d = EQUIPMENT.find((e) => e.id === id);
  if (!d) throw new Error(`no card ${id}`);
  return d.value;
}

/** Build an exact GameState by hand (the engine treats GameState as plain data). */
export function buildState(f: Fixture): GameState {
  const n = f.stands.length;
  const standsIn = f.stands.map((h) => h.map((st) => [...st]));
  if (f.unlock && f.unlock.length > 0) {
    const extra = [...f.unlock].sort((a, b) => a - b).flatMap((v) => [`${v}*`, `${v}*`]);
    standsIn[n - 1] = [...standsIn[n - 1], extra];
  }
  const players = standsIn.map((standCodes, i) => {
    const stands = standCodes.map((codes) => {
      const parsed = codes.map(parseWire);
      for (let k = 1; k < parsed.length; k++) {
        if (parsed[k].wire.sort < parsed[k - 1].wire.sort) {
          throw new Error(`fixture bug: seat ${i} stand not ascending: ${codes.join(',')}`);
        }
      }
      return { wires: parsed.map((p) => p.wire), cut: parsed.map((p) => p.cut) };
    });
    return {
      id: i as PlayerId,
      name: NAMES[i],
      stands,
      scannerUsed: (f.scannerUsed ?? []).includes(i as PlayerId),
    };
  });
  const all = players.flatMap((p) => p.stands.flatMap((s) => s.wires));
  const setAside = (f.setAside ?? []).map((c) => parseWire(c).wire);
  const reds = all.filter((w) => w.color === 'red');
  const yellows = all.filter((w) => w.color === 'yellow');
  const setup: SetupConfig = f.setup ?? {
    blueMax: 12,
    red: { inPlay: reds.length, drawn: reds.length },
    yellow: { inPlay: yellows.length, drawn: yellows.length },
  };
  const markers: ColorMarker[] = [...reds, ...yellows, ...setAside].map((w) => ({
    color: w.color as 'red' | 'yellow',
    sort: w.sort,
    certain: setAside.length === 0,
  }));
  const captain = f.captain ?? 0;
  const phase = f.phase ?? 'play';
  if (n < 2) throw new Error('fixture bug: need 2+ seats');
  return {
    seed: f.seed ?? 99,
    rng: 12345,
    setup,
    players,
    captain,
    current: f.current ?? captain,
    phase,
    turn: f.turn ?? (phase === 'setup' ? 0 : 1),
    mistakes: f.mistakes ?? 0,
    infoTokens: f.infoTokens ?? [],
    markers,
    setAside,
    pending: f.pending ?? null,
    outcome: null,
    log: [],
    equipment: (f.equipment ?? []).map((code) => {
      const used = code.startsWith('!');
      const id = (used ? code.slice(1) : code) as EquipmentId;
      return { id, value: eqValue(id), used };
    }),
    labels: (f.labels ?? []).map((l) => ({ ...l })),
    stabilized: f.stabilized ?? false,
  };
}

export const ref = (player: number, stand: number, slot: number): WireRef => ({
  player: player as PlayerId,
  stand,
  slot,
});

export function wireAt(s: GameState, r: WireRef): Wire {
  return s.players[r.player].stands[r.stand].wires[r.slot];
}
export function isCut(s: GameState, r: WireRef): boolean {
  return s.players[r.player].stands[r.stand].cut[r.slot];
}
export function uncutCount(s: GameState, p: PlayerId): number {
  return s.players[p].stands.reduce((a, st) => a + st.cut.filter((c) => !c).length, 0);
}
export function cutCount(s: GameState): number {
  return s.players.reduce((a, p) => a + p.stands.reduce((b, st) => b + st.cut.filter(Boolean).length, 0), 0);
}
/** All refs of seat p, in hand order (first stand first). */
export function refsOf(s: GameState, p: PlayerId): WireRef[] {
  const out: WireRef[] = [];
  s.players[p].stands.forEach((st, si) => st.wires.forEach((_, i) => out.push(ref(p, si, i))));
  return out;
}

// ---------------------------------------------------------------------------
// Action helpers
// ---------------------------------------------------------------------------

export const dual = (player: number, targets: WireRef[], value: CutValue, own?: { stand: number; slot: number }): Action => ({
  type: 'dualCut',
  player: player as PlayerId,
  targets,
  value,
  ...(own ? { own } : {}),
});
export const useEq = (player: number, use: EquipmentUse | Record<string, unknown>): Action =>
  ({ type: 'useEquipment', player: player as PlayerId, use } as Action);
export const detect = (
  player: number,
  targets: WireRef[],
  value: CutValue,
  extra: { detector?: 'scanner' | 'triple' | 'sweep'; value2?: CutValue; own?: { stand: number; slot: number } } = {},
): Action => ({ type: 'dualCut', player: player as PlayerId, targets, value, ...extra });
export const solo = (player: number, value: CutValue): Action => ({ type: 'soloCut', player: player as PlayerId, value });
export const reveal = (player: number): Action => ({ type: 'revealReds', player: player as PlayerId });
export const choose = (player: number, option: number): Action => ({ type: 'choose', player: player as PlayerId, option });
export const setupInfo = (player: number, stand: number, slot: number): Action => ({
  type: 'setupInfo',
  player: player as PlayerId,
  wire: { stand, slot },
});

export function withPlayer(intent: Intent, player: PlayerId): Action {
  return { ...intent, player } as Action;
}

/** Apply an action that must succeed; throws with the engine's error otherwise. */
export function act(state: GameState, action: Action): GameState {
  const r = applyAction(state, action);
  if (!r.ok) throw new Error(`expected ok for ${JSON.stringify(action)}, got ${r.code}: ${r.error}`);
  return r.state;
}

/**
 * R-reveal-choice: apply a dual cut (or a `choose`) and, if it opens an `ownCut`
 * prompt, answer it as the actor by revealing `pick` (default: the first option,
 * i.e. the leftmost candidate).
 */
export function cutThen(state: GameState, action: Action, pick?: { stand: number; slot: number }): GameState {
  let s = act(state, action);
  if (s.pending?.kind === 'ownCut') {
    const opts = s.pending.options;
    const i = pick ? opts.findIndex((o) => o.stand === pick.stand && o.slot === pick.slot) : 0;
    if (i < 0) throw new Error(`own wire ${JSON.stringify(pick)} is not among the ownCut options`);
    s = act(s, { type: 'choose', player: s.pending.chooser, option: i });
  }
  return s;
}

/** Assert an action is rejected with `code` (or one of `code`), with a message, leaving the input untouched. */
export function expectError(state: GameState, action: Action, code: RuleErrorCode | RuleErrorCode[]): void {
  const before = JSON.stringify(state);
  const r = applyAction(state, action);
  expect(r.ok, `expected ${code} for ${JSON.stringify(action)}`).toBe(false);
  if (!r.ok) {
    if (Array.isArray(code)) expect(code).toContain(r.code);
    else expect(r.code).toBe(code);
    expect(typeof r.error).toBe('string');
    expect(r.error.length).toBeGreaterThan(0);
  }
  expect(JSON.stringify(state)).toBe(before);
}

export function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
  }
  return o;
}

export function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Who must act now: the pending chooser, else the current player. */
export function actor(s: GameState): PlayerId {
  return s.pending ? s.pending.chooser : s.current;
}

/** Plays setup by pointing each seat's token at its first blue wire. */
export function finishSetup(state: GameState): GameState {
  let s = state;
  let guard = 0;
  while (s.phase === 'setup') {
    if (guard++ > 10) throw new Error('setup did not finish');
    const p = s.current;
    const r = refsOf(s, p).find((x) => wireAt(s, x).color === 'blue' && !isCut(s, x));
    if (!r) throw new Error(`seat ${p} has no blue wire but is asked for a setup token`);
    s = act(s, setupInfo(p, r.stand, r.slot));
  }
  return s;
}

/** Random legal play using legalIntents (with random Dual Scanner use), until over or maxSteps. */
export function playRandom(
  state: GameState,
  rand: () => number,
  maxSteps = 500,
  onStep?: (prev: GameState, action: Action, next: GameState) => void,
): GameState {
  let s = state;
  for (let i = 0; i < maxSteps && s.phase !== 'over'; i++) {
    const p = actor(s);
    const intents = legalIntents(s, p);
    if (intents.length === 0) throw new Error(`no legal intents for seat ${p} in phase ${s.phase}`);
    let a = withPlayer(intents[Math.floor(rand() * intents.length)], p);
    // Occasionally upgrade a dual cut to a Dual Scanner use.
    if (a.type === 'dualCut' && !s.players[p].scannerUsed && rand() < 0.2) {
      const t = a.targets[0];
      const extra = refsOf(s, t.player).find(
        (r) => !isCut(s, r) && !(r.stand === t.stand && r.slot === t.slot),
      );
      if (extra) a = { ...a, targets: [t, extra] };
    }
    const next = act(s, a);
    onStep?.(s, a, next);
    s = next;
  }
  return s;
}
