import { describe, expect, it } from 'vitest';
import { applyAction, createGame, intentToAction, legalIntents } from '../../src/engine/game';
import { validateSetup } from '../../src/engine/setup';
import { projectView } from '../../src/engine/view';
import {
  PRESETS,
  type Action,
  type EquipmentUse,
  type GameState,
  type LogEntry,
  type PlayerId,
  type Result,
  type SetupConfig,
} from '../../src/engine/types';
import { makeState, ref, type Layout } from './fixtures';

const setupOf = (id: string): SetupConfig => PRESETS.find((p) => p.id === id)!.setup;

function ok(res: Result): GameState {
  if (!res.ok) throw new Error(`expected ok, got ${res.code}: ${res.error}`);
  return res.state;
}
const code = (res: Result): string => (res.ok ? 'OK' : res.code);

/** applyAction must never mutate its input. */
function act(state: GameState, action: Action): Result {
  const before = JSON.stringify(state);
  const res = applyAction(state, action);
  expect(JSON.stringify(state)).toBe(before);
  return res;
}
const use = (s: GameState, player: number, u: EquipmentUse): Result => act(s, { type: 'useEquipment', player: player as PlayerId, use: u });
const lastLog = (s: GameState): LogEntry => s.log[s.log.length - 1];
const card = (s: GameState, id: string) => s.equipment!.find((c) => c.id === id)!;

/**
 * Ann (0): [2, 4, 6] [8, y9, 10]
 * Bob (1): [2, 3, r5, 6] [8, 8, 11]   (+ an all-cut extra stand when `unlock` is used)
 */
const base = (extra: Partial<Layout> = {}): GameState =>
  makeState({
    hands: [
      [
        [2, 4, 6],
        [8, 'y9', 10],
      ],
      [
        [2, 3, 'r5', 6],
        [8, 8, 11],
      ],
    ],
    ...extra,
  });

// ---------------------------------------------------------------------------

describe('R-equipment: dealing the cards', () => {
  it('draws playerCount distinct cards after the deal, only when the setup asks for them', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const s = createGame({ seed, names: ['A', 'B'], setup: setupOf('standard') });
      expect(s.equipment).toHaveLength(2);
      expect(new Set(s.equipment!.map((c) => c.id)).size).toBe(2);
      expect(s.equipment!.every((c) => !c.used)).toBe(true);
      expect(s.equipment!.map((c) => c.value)).toEqual([...s.equipment!.map((c) => c.value)].sort((a, b) => a - b));
      // The deal is the same with or without equipment (cards are drawn afterwards).
      const plain = createGame({ seed, names: ['A', 'B'], setup: { ...setupOf('standard'), equipment: false } });
      expect(plain.players).toEqual(s.players);
      expect(plain.equipment).toEqual([]);
    }
    const t = createGame({ seed: 3, names: ['A', 'B'], setup: setupOf('training') });
    expect(t.equipment).toEqual([]);
    expect(projectView(t, 0).equipment).toEqual([]);
    expect(createGame({ seed: 3, names: ['a', 'b', 'c', 'd', 'e'], setup: setupOf('hard') }).equipment).toHaveLength(5);
  });

  it('only cards with value <= blueMax are eligible; all of them if fewer than the player count', () => {
    const small = (blueMax: number): SetupConfig => ({ blueMax, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 }, equipment: true });
    const seen = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      const s = createGame({ seed, names: ['A', 'B'], setup: small(6) });
      for (const c of s.equipment!) {
        expect(c.value).toBeLessThanOrEqual(6);
        seen.add(c.id);
      }
    }
    expect(seen.size).toBeGreaterThan(3);
    expect(createGame({ seed: 1, names: ['A', 'B'], setup: small(1) }).equipment!.map((c) => c.id)).toEqual(['mismatchTag']);
    const four = createGame({ seed: 1, names: ['a', 'b', 'c', 'd', 'e'], setup: small(4) });
    expect(four.equipment!.map((c) => c.value)).toEqual([1, 2, 3, 4]);
  });

  it('validateSetup checks the equipment flag', () => {
    expect(validateSetup({ ...setupOf('standard'), equipment: 'yes' as unknown as boolean })).toMatch(/Equipment/);
    expect(validateSetup({ ...setupOf('training'), equipment: true })).toBeNull();
  });
});

describe('R-eq-unlock and R-eq-timing', () => {
  it('locked until two blue wires of the card value are cut; spent once used', () => {
    const locked = base({ equipment: ['fuseRewind'], mistakes: 1 });
    expect(code(use(locked, 0, { id: 'fuseRewind' }))).toBe('EQUIPMENT_LOCKED');
    expect(projectView(locked, 0).equipment).toEqual([{ id: 'fuseRewind', value: 6, used: false, unlocked: false }]);
    // One 6 cut is not enough.
    const one = base({ equipment: ['fuseRewind'], mistakes: 1, cut: [[0, 0, 2]] });
    expect(code(use(one, 0, { id: 'fuseRewind' }))).toBe('EQUIPMENT_LOCKED');
    // Two (any seats, any way) unlock it.
    const two = base({ equipment: ['fuseRewind'], mistakes: 1, cut: [[0, 0, 2], [1, 0, 3]] });
    expect(projectView(two, 1).equipment[0].unlocked).toBe(true);
    const after = ok(use(two, 0, { id: 'fuseRewind' }));
    expect(after.mistakes).toBe(0);
    expect(card(after, 'fuseRewind').used).toBe(true);
    expect(lastLog(after)).toEqual({ type: 'equipment', turn: 1, player: 0, id: 'fuseRewind', mistakes: 0 });
    expect(code(use({ ...after, mistakes: 1 }, 0, { id: 'fuseRewind' }))).toBe('EQUIPMENT_USED');
  });

  it('refuses cards that are not on the board, during setup, during a pending choice and after the end', () => {
    const s = base({ equipment: ['fuseRewind'], unlock: [6], mistakes: 1 });
    expect(code(use(s, 0, { id: 'teamPing', value: 3 }))).toBe('NO_SUCH_EQUIPMENT');
    expect(code(use(s, 0, { id: 'bogus' } as unknown as EquipmentUse))).toBe('NO_SUCH_EQUIPMENT');
    expect(code(use(s, 0, null as unknown as EquipmentUse))).toBe('NO_SUCH_EQUIPMENT');
    expect(code(use({ ...s, phase: 'setup' }, 0, { id: 'fuseRewind' }))).toBe('WRONG_PHASE');
    expect(code(use({ ...s, phase: 'over', outcome: { result: 'win' } }, 0, { id: 'fuseRewind' }))).toBe('GAME_OVER');
    const pending = { ...s, pending: { kind: 'scannerInfo' as const, chooser: 1 as PlayerId, actor: 0 as PlayerId, options: [ref(1, 0, 0), ref(1, 0, 1)], value: 4 } };
    expect(code(use(pending, 0, { id: 'fuseRewind' }))).toBe('PENDING_CHOICE');
    expect(code(use(pending, 1, { id: 'fuseRewind' }))).toBe('PENDING_CHOICE');
  });

  it('detector and probe cards are used through dualCut, not useEquipment', () => {
    const s = base({ equipment: ['tripleScanner', 'standSweep', 'eitherOrProbe'], unlock: [3, 5, 10] });
    for (const id of ['tripleScanner', 'standSweep', 'eitherOrProbe'] as const) {
      expect(code(use(s, 0, { id } as unknown as EquipmentUse))).toBe('BAD_EQUIPMENT_USE');
    }
  });

  it('anytime cards work off-turn and do not end the turn; turn cards do not', () => {
    const s = base({ equipment: ['fuseRewind', 'handOff', 'shockAbsorber'], unlock: [6, 11, 9], mistakes: 1 });
    const after = ok(use(s, 1, { id: 'fuseRewind' }));
    expect(after.current).toBe(0);
    expect(after.turn).toBe(1);
    expect(after.mistakes).toBe(0);
    expect(code(use(s, 1, { id: 'handOff', next: 0 }))).toBe('NOT_YOUR_TURN');
    expect(code(use(s, 1, { id: 'shockAbsorber' }))).toBe('NOT_YOUR_TURN');
  });
});

describe('cards one by one', () => {
  it('Match / Mismatch Tag: neighbouring own wires, at most one cut, values must agree, one tag per pair', () => {
    const hands: Layout['hands'] = [
      [
        [2, 4, 4],
        ['y1', 'y3', 10],
      ],
      [
        [2, 3, 'r5', 6],
        [8, 8, 11],
      ],
    ];
    const s = makeState({ hands, equipment: ['matchTag', 'mismatchTag'], unlock: [12, 1] });
    expect(code(use(s, 0, { id: 'matchTag', at: { stand: 0, slot: 0 } }))).toBe('BAD_EQUIPMENT_USE'); // 2 ≠ 4
    expect(code(use(s, 0, { id: 'mismatchTag', at: { stand: 0, slot: 1 } }))).toBe('BAD_EQUIPMENT_USE'); // 4 = 4
    expect(code(use(s, 0, { id: 'matchTag', at: { stand: 0, slot: 2 } }))).toBe('BAD_EQUIPMENT_USE'); // no right neighbour
    expect(code(use(s, 0, { id: 'matchTag', at: { stand: 5, slot: 0 } }))).toBe('BAD_EQUIPMENT_USE');
    expect(code(use(s, 0, { id: 'mismatchTag', at: { stand: 1, slot: 0 } }))).toBe('BAD_EQUIPMENT_USE'); // yellow = yellow
    const m = ok(use(s, 0, { id: 'matchTag', at: { stand: 1, slot: 0 } }));
    expect(m.labels).toEqual([{ kind: 'equal', player: 0, stand: 1, slot: 0 }]);
    expect(lastLog(m)).toEqual({ type: 'equipment', turn: 1, player: 0, id: 'matchTag', label: { kind: 'equal', player: 0, stand: 1, slot: 0 } });
    expect(projectView(m, 1).labels).toEqual(m.labels);
    // Same pair cannot carry a second tag.
    expect(code(use(m, 0, { id: 'mismatchTag', at: { stand: 1, slot: 0 } }))).toBe('BAD_EQUIPMENT_USE');
    // One cut wire is fine; two are not.
    const oneCut = makeState({ hands, equipment: ['mismatchTag'], unlock: [1], cut: [[0, 0, 0]] });
    expect(ok(use(oneCut, 0, { id: 'mismatchTag', at: { stand: 0, slot: 0 } })).labels).toEqual([{ kind: 'notEqual', player: 0, stand: 0, slot: 0 }]);
    const twoCut = makeState({ hands, equipment: ['mismatchTag'], unlock: [1], cut: [[0, 0, 0], [0, 0, 1]] });
    expect(code(use(twoCut, 0, { id: 'mismatchTag', at: { stand: 0, slot: 0 } }))).toBe('BAD_EQUIPMENT_USE');
    // Off-turn, on Bob's own stand.
    const bob = ok(use(s, 1, { id: 'matchTag', at: { stand: 1, slot: 0 } }));
    expect(bob.labels).toEqual([{ kind: 'equal', player: 1, stand: 1, slot: 0 }]);
    expect(bob.current).toBe(0);
  });

  it('Marker Pen: an info token on one of your own uncut blue wires', () => {
    const s = base({ equipment: ['markerPen'], unlock: [4], cut: [[0, 0, 0]] });
    expect(code(use(s, 0, { id: 'markerPen', at: { stand: 1, slot: 1 } }))).toBe('BAD_EQUIPMENT_USE'); // yellow
    expect(code(use(s, 0, { id: 'markerPen', at: { stand: 0, slot: 0 } }))).toBe('BAD_EQUIPMENT_USE'); // cut
    expect(code(use(s, 0, { id: 'markerPen', at: { stand: 0, slot: 9 } }))).toBe('BAD_EQUIPMENT_USE');
    const after = ok(use(s, 0, { id: 'markerPen', at: { stand: 0, slot: 1 } }));
    expect(after.infoTokens).toEqual([{ at: ref(0, 0, 1), value: 4 }]);
    expect(lastLog(after)).toMatchObject({ id: 'markerPen', info: { at: ref(0, 0, 1), value: 4 } });
  });

  it('Fuse Rewind needs a mistake to take back', () => {
    expect(code(use(base({ equipment: ['fuseRewind'], unlock: [6] }), 0, { id: 'fuseRewind' }))).toBe('BAD_EQUIPMENT_USE');
  });

  it('Recharge: one or two different seats with a spent scanner', () => {
    const s = base({ equipment: ['recharge'], unlock: [7] });
    s.players[0].scannerUsed = true;
    expect(code(use(s, 0, { id: 'recharge', seats: [1] }))).toBe('BAD_EQUIPMENT_USE');
    expect(code(use(s, 0, { id: 'recharge', seats: [0, 0] }))).toBe('BAD_EQUIPMENT_USE');
    expect(code(use(s, 0, { id: 'recharge', seats: [0, 1] }))).toBe('BAD_EQUIPMENT_USE');
    expect(code(use(s, 0, { id: 'recharge', seats: [] }))).toBe('BAD_EQUIPMENT_USE');
    expect(code(use(s, 0, { id: 'recharge', seats: [0, 3 as PlayerId] }))).toBe('BAD_EQUIPMENT_USE');
    const one = ok(use(s, 1, { id: 'recharge', seats: [0] }));
    expect(one.players[0].scannerUsed).toBe(false);
    expect(lastLog(one)).toMatchObject({ id: 'recharge', seats: [0], player: 1 });
    s.players[1].scannerUsed = true;
    const both = ok(use(s, 0, { id: 'recharge', seats: [1, 0] }));
    expect(both.players.map((p) => p.scannerUsed)).toEqual([false, false]);
  });

  it('Team Ping reports, per seat and stand, whether an uncut blue of that number is there', () => {
    const s = base({ equipment: ['teamPing'], unlock: [8], cut: [[1, 1, 0]] });
    const after = ok(use(s, 0, { id: 'teamPing', value: 8 }));
    // Bob's extra (all-cut) unlock stand answers false.
    expect(lastLog(after)).toEqual({
      type: 'equipment',
      turn: 1,
      player: 0,
      id: 'teamPing',
      ping: { value: 8, answers: [[false, true], [false, true, false]] },
    });
    const two = ok(use(s, 0, { id: 'teamPing', value: 2 }));
    expect((lastLog(two) as Extract<LogEntry, { type: 'equipment' }>).ping!.answers).toEqual([[true, false], [true, false, false]]);
    for (const v of [0, 13, 2.5, '8']) expect(code(use(s, 0, { id: 'teamPing', value: v as number }))).toBe('BAD_EQUIPMENT_USE');
    const small = base({ equipment: ['teamPing'], unlock: [8], setup: { blueMax: 9, red: { inPlay: 1, drawn: 1 }, yellow: { inPlay: 1, drawn: 1 } } });
    expect(code(use(small, 0, { id: 'teamPing', value: 10 }))).toBe('BAD_EQUIPMENT_USE');
  });

  it('Hand Off: the turn goes to the chosen teammate and continues clockwise from there', () => {
    const s = makeState({ hands: [[[1, 2]], [[3, 4]], [[5, 6]], [[7, 'y8']]], equipment: ['handOff'], unlock: [11] });
    expect(code(use(s, 0, { id: 'handOff', next: 0 }))).toBe('BAD_EQUIPMENT_USE');
    expect(code(use(s, 0, { id: 'handOff', next: 7 as PlayerId }))).toBe('BAD_EQUIPMENT_USE');
    const empty = makeState({ hands: [[[1, 2]], [[3, 4]], [[5, 6]], [[7, 'y8']]], equipment: ['handOff'], unlock: [11], cut: [[2, 0, 0], [2, 0, 1]] });
    expect(code(use(empty, 0, { id: 'handOff', next: 2 }))).toBe('BAD_EQUIPMENT_USE');
    const after = ok(use(s, 0, { id: 'handOff', next: 2 }));
    expect(after.current).toBe(2);
    expect(after.turn).toBe(2);
    expect(lastLog(after)).toEqual({ type: 'equipment', turn: 1, player: 0, id: 'handOff', next: 2 });
    const next = ok(act(after, { type: 'dualCut', player: 2, targets: [ref(0, 0, 0)], value: 5 }));
    expect(next.current).toBe(3);
  });
});

describe('Shock Absorber', () => {
  const hands: Layout['hands'] = [
    [
      [2, 4, 6],
      [8, 'y9', 10],
    ],
    [
      [2, 3, 'r5', 'r6'],
      [7, 8, 11],
    ],
  ];
  const armed = (): GameState => {
    const s = makeState({ hands, equipment: ['shockAbsorber'], unlock: [9] });
    const a = ok(use(s, 0, { id: 'shockAbsorber' }));
    expect(a.stabilized).toBe(true);
    expect(projectView(a, 1).stabilized).toBe(true);
    expect(a.current).toBe(0);
    return a;
  };

  it('can be switched on once, by the current seat', () => {
    const a = armed();
    expect(code(use(a, 0, { id: 'shockAbsorber' }))).toBe('EQUIPMENT_USED');
    const twice = { ...a, equipment: [{ id: 'shockAbsorber' as const, value: 9, used: false }] };
    expect(code(use(twice, 0, { id: 'shockAbsorber' }))).toBe('BAD_EQUIPMENT_USE');
  });

  it('a non-red miss: info token, no mistake; the protection ends with the turn', () => {
    const after = ok(act(armed(), { type: 'dualCut', player: 0, targets: [ref(1, 0, 1)], value: 2 }));
    expect(after.mistakes).toBe(0);
    expect(after.infoTokens).toEqual([{ at: ref(1, 0, 1), value: 3 }]);
    expect(after.log.at(-1)).toMatchObject({ type: 'dualCut', success: false, stabilized: true, mistakes: 0, info: { at: ref(1, 0, 1), value: 3 } });
    expect(after.stabilized).toBe(false);
    expect(after.current).toBe(1);
  });

  it('a red miss: no explosion, the red stays hidden and gets no token', () => {
    const after = ok(act(armed(), { type: 'dualCut', player: 0, targets: [ref(1, 0, 2)], value: 2 }));
    expect(after.phase).toBe('play');
    expect(after.outcome).toBeNull();
    expect(after.players[1].stands[0].cut[2]).toBe(false);
    expect(after.infoTokens).toEqual([]);
    expect(after.mistakes).toBe(0);
    expect(after.log.at(-1)).toMatchObject({ success: false, stabilized: true });
    expect(after.log.at(-1)).not.toHaveProperty('red');
    expect(projectView(after, 0).seats[1].stands[0][2].wire).toBeNull();
  });

  it('several targets: all red → nothing; two non-red → the teammate picks the token, no mistake', () => {
    const reds = ok(act(armed(), { type: 'dualCut', player: 0, targets: [ref(1, 0, 2), ref(1, 0, 3)], value: 2 }));
    expect(reds.phase).toBe('play');
    expect(reds.mistakes).toBe(0);
    expect(reds.players[1].stands[0].cut).toEqual([false, false, false, false]);
    const mid = ok(act(armed(), { type: 'dualCut', player: 0, targets: [ref(1, 1, 0), ref(1, 1, 2)], value: 2 }));
    expect(mid.pending).toMatchObject({ kind: 'scannerInfo', chooser: 1, options: [ref(1, 1, 0), ref(1, 1, 2)] });
    expect(mid.mistakes).toBe(0);
    const after = ok(act(mid, { type: 'choose', player: 1, option: 1 }));
    expect(after.infoTokens).toEqual([{ at: ref(1, 1, 2), value: 11 }]);
    expect(after.stabilized).toBe(false);
    expect(after.current).toBe(1);
  });

  it('a hit works as usual', () => {
    const after = ok(act(armed(), { type: 'dualCut', player: 0, targets: [ref(1, 1, 1)], value: 8 }));
    expect(after.players[1].stands[1].cut[1]).toBe(true);
    expect(after.log.at(-1)).not.toHaveProperty('stabilized');
  });
});

describe('R-detectors', () => {
  /** Ann: [3, 5, 7] [9, y10]; Bob: [1, 3, r4, 5] [7, y8, 9, 9]. */
  const det = (extra: Partial<Layout> = {}): GameState =>
    makeState({
      hands: [
        [
          [3, 5, 7],
          [9, 'y10'],
        ],
        [
          [1, 3, 'r4', 5],
          [7, 'y8', 9, 9],
        ],
      ],
      equipment: ['tripleScanner', 'standSweep', 'eitherOrProbe'],
      unlock: [3, 5, 10],
      ...extra,
    });
  const dual = (s: GameState, targets: ReturnType<typeof ref>[], value: number | 'yellow', more: object = {}) =>
    act(s, { type: 'dualCut', player: 0, targets, value, ...more });

  it('validates detector shape and value rules', () => {
    const s = det();
    expect(code(dual(s, [ref(1, 0, 0), ref(1, 0, 1)], 3, { detector: 'triple' }))).toBe('BAD_TARGET');
    expect(code(dual(s, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 3)], 3))).toBe('BAD_TARGET');
    expect(code(dual(s, [ref(1, 0, 0)], 3, { detector: 'scanner' }))).toBe('BAD_TARGET');
    expect(code(dual(s, [ref(1, 0, 0)], 3, { detector: 'laser' }))).toBe('BAD_VALUE');
    expect(code(dual(s, [ref(1, 1, 0), ref(1, 1, 1), ref(1, 1, 2)], 'yellow', { detector: 'triple' }))).toBe('BAD_VALUE');
    expect(code(dual(s, [ref(1, 1, 0), ref(1, 1, 1), ref(1, 1, 2)], 9, { detector: 'triple', value2: 'yellow' }))).toBe('BAD_VALUE');
    expect(code(dual(s, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)], 3, { detector: 'sweep' }))).toBe('BAD_TARGET'); // misses (1,0,3)
    expect(code(dual(s, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2), ref(1, 1, 0)], 3, { detector: 'sweep' }))).toBe('BAD_TARGET');
    expect(code(dual(det({ equipment: [] }), [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 3)], 3, { detector: 'triple' }))).toBe('NO_SUCH_EQUIPMENT');
    expect(code(dual(det({ unlock: [] }), [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 3)], 3, { detector: 'triple' }))).toBe('EQUIPMENT_LOCKED');
    // Probe: a second, different value that I hold.
    expect(code(dual(s, [ref(1, 0, 0)], 3, { value2: 3 }))).toBe('BAD_VALUE');
    expect(code(dual(s, [ref(1, 0, 0)], 3, { value2: 1 }))).toBe('VALUE_NOT_IN_HAND');
    expect(code(dual(det({ equipment: [] }), [ref(1, 0, 0)], 3, { value2: 5 }))).toBe('NO_SUCH_EQUIPMENT');
    // Ruling 20: an `own` that is not of the matched value is ignored, not refused.
    expect(code(dual(s, [ref(1, 0, 0)], 3, { value2: 5, own: { stand: 1, slot: 0 } }))).toBe('OK'); // own is a 9
    expect(code(dual(s, [ref(1, 0, 0)], 3, { own: { stand: 7, slot: 0 } }))).toBe('BAD_REF');
  });

  it('Triple Scanner, one match: cut it and my wire of that value; the card is spent, the Dual Scanner is not', () => {
    const after = ok(dual(det(), [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 3)], 3, { detector: 'triple' }));
    expect(after.players[1].stands[0].cut).toEqual([false, true, false, false]);
    expect(after.players[0].stands[0].cut).toEqual([true, false, false]);
    expect(card(after, 'tripleScanner').used).toBe(true);
    expect(after.players[0].scannerUsed).toBe(false);
    expect(after.log.at(-1)).toMatchObject({ detector: 'triple', equipment: ['tripleScanner'], success: true, cutTarget: ref(1, 0, 1), cutOwn: ref(0, 0, 0) });
  });

  it('Triple Scanner + Probe, two matches of different values: the teammate picks; my wire matches the pick', () => {
    const mid = ok(dual(det(), [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 3)], 5, { detector: 'triple', value2: 3 }));
    expect(mid.pending).toEqual({ kind: 'scannerCut', chooser: 1, actor: 0, options: [ref(1, 0, 1), ref(1, 0, 3)], value: 5, value2: 3 });
    expect(card(mid, 'eitherOrProbe').used).toBe(true);
    expect(card(mid, 'tripleScanner').used).toBe(true);
    expect(mid.log.at(-1)).toMatchObject({ equipment: ['tripleScanner', 'eitherOrProbe'], value2: 3, success: true });
    const after = ok(act(mid, { type: 'choose', player: 1, option: 0 }));
    expect(after.players[1].stands[0].cut).toEqual([false, true, false, false]);
    // The chosen wire is a 3, so my 3 is cut (not my 5).
    expect(after.players[0].stands[0].cut).toEqual([true, false, false]);
    expect(after.log.at(-1)).toMatchObject({ cutTarget: ref(1, 0, 1), cutOwn: ref(0, 0, 0) });
  });

  it('a named `own` is honoured across the pending choice when it has the chosen value', () => {
    const s = makeState({ hands: [[[9], [9]], [[9, 9], [1]]] });
    const mid = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], value: 9, own: { stand: 1, slot: 0 } }));
    expect(mid.pending!.own).toEqual({ stand: 1, slot: 0 });
    const after = ok(act(mid, { type: 'choose', player: 1, option: 0 }));
    expect(after.players[0].stands[1].cut).toEqual([true]);
    expect(after.players[0].stands[0].cut).toEqual([false]);
  });

  it('Triple Scanner, no match: a mistake, then the teammate picks among the non-red targets', () => {
    const mid = ok(dual(det(), [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)], 7, { detector: 'triple' }));
    expect(mid.mistakes).toBe(1);
    expect(mid.pending).toMatchObject({ kind: 'scannerInfo', options: [ref(1, 0, 0), ref(1, 0, 1)] });
    const after = ok(act(mid, { type: 'choose', player: 1, option: 0 }));
    expect(after.infoTokens).toEqual([{ at: ref(1, 0, 0), value: 1 }]);
  });

  it('Dual Scanner, no match, one red: the token goes on the other wire automatically', () => {
    const after = ok(dual(det(), [ref(1, 0, 0), ref(1, 0, 2)], 7, { detector: 'scanner' }));
    expect(after.infoTokens).toEqual([{ at: ref(1, 0, 0), value: 1 }]);
    expect(after.players[0].scannerUsed).toBe(true);
    expect(after.log.at(-1)).toMatchObject({ detector: 'scanner' });
  });

  it('Stand Sweep: every uncut wire of one stand; 1 match cuts, 2 matches let the teammate choose', () => {
    const one = ok(dual(det(), [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2), ref(1, 0, 3)], 5, { detector: 'sweep' }));
    expect(one.players[1].stands[0].cut).toEqual([false, false, false, true]);
    expect(card(one, 'standSweep').used).toBe(true);
    const two = ok(dual(det(), [ref(1, 1, 0), ref(1, 1, 1), ref(1, 1, 2), ref(1, 1, 3)], 9, { detector: 'sweep' }));
    expect(two.pending).toMatchObject({ kind: 'scannerCut', options: [ref(1, 1, 2), ref(1, 1, 3)] });
    // After a cut, the sweep covers only the uncut wires.
    const part = det({ cut: [[1, 0, 0]] });
    expect(code(dual(part, [ref(1, 0, 1), ref(1, 0, 2), ref(1, 0, 3)], 5, { detector: 'sweep' }))).toBe('OK');
    expect(code(dual(part, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2), ref(1, 0, 3)], 5, { detector: 'sweep' }))).toBe('ALREADY_CUT');
  });

  it('Either-Or Probe on one wire: either value cuts, and my wire of the matched value goes', () => {
    const after = ok(dual(det(), [ref(1, 1, 0)], 3, { value2: 7, own: { stand: 0, slot: 0 } }));
    expect(after.players[1].stands[1].cut[0]).toBe(true);
    // `own` was a 3 but the wire was a 7: my leftmost 7 is cut instead.
    expect(after.players[0].stands[0].cut).toEqual([false, false, true]);
    expect(after.log.at(-1)).toMatchObject({ value: 3, value2: 7, equipment: ['eitherOrProbe'], cutOwn: ref(0, 0, 2) });
    expect(after.log.at(-1)).not.toHaveProperty('detector');
    const yellow = ok(dual(det(), [ref(1, 1, 1)], 3, { value2: 'yellow' }));
    expect(yellow.players[0].stands[1].cut).toEqual([false, true]);
    const miss = ok(dual(det(), [ref(1, 0, 0)], 3, { value2: 5 }));
    expect(miss.mistakes).toBe(1);
    expect(card(miss, 'eitherOrProbe').used).toBe(true);
  });
});

describe('Wire Swap (R-eq-wireSwap)', () => {
  /**
   * Ann: [2, 4*, 6] [8, y9, 10]   (* cut)
   * Bob: [2, 3, r5, 6] [8, 8, 11] (+ all-cut unlock stand)
   */
  const swapBase = (): GameState => {
    const s = base({ equipment: ['wireSwap'], unlock: [2], cut: [[0, 0, 1]] });
    s.infoTokens = [
      { at: ref(0, 0, 0), value: 2 }, // on the wire Ann gives: removed
      { at: ref(0, 0, 2), value: 6 }, // slides left
      { at: ref(1, 1, 0), value: 8 }, // slides right
    ];
    s.labels = [
      { kind: 'notEqual', player: 0, stand: 0, slot: 0 }, // covers the given wire: removed
      { kind: 'notEqual', player: 0, stand: 0, slot: 1 }, // 4|6 → slots 0|1
      { kind: 'equal', player: 1, stand: 1, slot: 0 }, // 8|8 → slots 1|2
      { kind: 'notEqual', player: 1, stand: 1, slot: 1 }, // covers the wire Bob gives: removed
    ];
    return s;
  };

  it('trades the wires, re-sorts both stands and moves tokens and tags with their wires', () => {
    const s = swapBase();
    const mid = ok(use(s, 0, { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 1 }));
    expect(mid.pending).toEqual({
      kind: 'swapGive',
      chooser: 1,
      actor: 0,
      options: [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2), ref(1, 0, 3), ref(1, 1, 0), ref(1, 1, 1), ref(1, 1, 2)],
      value: 0,
      own: { stand: 0, slot: 0 },
    });
    expect(card(mid, 'wireSwap').used).toBe(true);
    expect(code(act(mid, { type: 'choose', player: 0, option: 0 }))).toBe('NOT_YOUR_TURN');
    const after = ok(act(mid, { type: 'choose', player: 1, option: 6 })); // Bob gives his 11
    // Ann's stand 0: [4*, 6, 11]; Bob's stand 1: [2, 8, 8].
    expect(after.players[0].stands[0].wires.map((w) => w.sort)).toEqual([4, 6, 11]);
    expect(after.players[0].stands[0].cut).toEqual([true, false, false]);
    expect(after.players[1].stands[1].wires.map((w) => w.sort)).toEqual([2, 8, 8]);
    expect(after.players[1].stands[1].cut).toEqual([false, false, false]);
    expect(after.infoTokens).toEqual([
      { at: ref(0, 0, 1), value: 6 },
      { at: ref(1, 1, 1), value: 8 },
    ]);
    expect(after.labels).toEqual([
      { kind: 'notEqual', player: 0, stand: 0, slot: 0 },
      { kind: 'equal', player: 1, stand: 1, slot: 1 },
    ]);
    const entry = after.log.at(-1)!;
    expect(entry).toEqual({
      type: 'equipment',
      turn: 1,
      player: 0,
      id: 'wireSwap',
      swap: { given: { from: ref(0, 0, 0), to: ref(1, 1, 0) }, received: { from: ref(1, 1, 2), to: ref(0, 0, 2) } },
    });
    // Positions only: no values in the log, and the turn is not over.
    expect(JSON.stringify(entry)).not.toMatch(/sort|color|value/);
    expect(after.current).toBe(0);
    expect(after.turn).toBe(1);
    expect(after.pending).toBeNull();
    // Privacy: Ann sees her new wire, not Bob's.
    const annView = projectView(after, 0);
    expect(annView.seats[0].stands[0][2].wire).toEqual({ color: 'blue', sort: 11 });
    expect(annView.seats[1].stands[1][0].wire).toBeNull();
  });

  it('equal sort keys: the incoming wire goes after the last equal one; a tag whose wires part is removed', () => {
    const s = base({ equipment: ['wireSwap'], unlock: [2] });
    s.labels = [{ kind: 'notEqual', player: 1, stand: 0, slot: 1 }]; // Bob 3|r5
    // Bob gives his 2 (1,0,0); Ann gives her 4 (0,0,1).
    const mid = ok(use(s, 0, { id: 'wireSwap', give: { stand: 0, slot: 1 }, with: 1 }));
    const after = ok(act(mid, { type: 'choose', player: 1, option: 0 }));
    expect(after.players[1].stands[0].wires.map((w) => w.sort)).toEqual([3, 4, 5.5, 6]);
    expect(after.labels).toEqual([]); // 3 and r5 are no longer neighbours
    // Ann's stand 0 had [2, 4, 6]; she receives a 2, which goes after her own 2.
    expect(after.players[0].stands[0].wires.map((w) => w.sort)).toEqual([2, 2, 6]);
    expect((after.log.at(-1) as Extract<LogEntry, { type: 'equipment' }>).swap!.received.to).toEqual(ref(0, 0, 1));
  });

  it('can be started off-turn; bad parameters are refused', () => {
    const s = base({ equipment: ['wireSwap'], unlock: [2] });
    const mid = ok(use(s, 1, { id: 'wireSwap', give: { stand: 1, slot: 2 }, with: 0 }));
    expect(mid.pending).toMatchObject({ kind: 'swapGive', chooser: 0, actor: 1 });
    const after = ok(act(mid, { type: 'choose', player: 0, option: 0 }));
    expect(after.current).toBe(0);
    expect(after.players[0].stands[0].wires.map((w) => w.sort)).toEqual([4, 6, 11]);
    expect(code(use(s, 0, { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 0 }))).toBe('BAD_EQUIPMENT_USE');
    expect(code(use(s, 0, { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 4 as PlayerId }))).toBe('BAD_EQUIPMENT_USE');
    expect(code(use(s, 0, { id: 'wireSwap', give: { stand: 3, slot: 0 }, with: 1 }))).toBe('BAD_EQUIPMENT_USE');
    const cut = base({ equipment: ['wireSwap'], unlock: [2], cut: [[0, 0, 0]] });
    expect(code(use(cut, 0, { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 1 }))).toBe('BAD_EQUIPMENT_USE');
  });
});

describe('legalIntents with equipment', () => {
  it('lists usable cards for any seat (anytime cards off-turn too), all accepted by applyAction', () => {
    const s = base({
      equipment: ['fuseRewind', 'teamPing', 'handOff', 'wireSwap', 'matchTag', 'recharge', 'tripleScanner'],
      unlock: [6, 8, 11, 2, 12, 7, 3],
      mistakes: 1,
    });
    s.players[1].scannerUsed = true;
    for (const p of [0, 1] as PlayerId[]) {
      const intents = legalIntents(s, p);
      for (const i of intents) expect(code(applyAction(s, intentToAction(i, p)))).toBe('OK');
      const uses = intents.filter((i) => i.type === 'useEquipment').map((i) => (i as { use: EquipmentUse }).use);
      expect(uses.filter((u) => u.id === 'teamPing')).toHaveLength(12);
      expect(uses.some((u) => u.id === 'fuseRewind')).toBe(true);
      expect(uses.some((u) => u.id === 'recharge')).toBe(true);
      expect(uses.some((u) => u.id === 'wireSwap')).toBe(true);
      expect(uses.filter((u) => u.id === 'handOff')).toHaveLength(p === 0 ? 1 : 0);
      expect(intents.some((i) => i.type === 'dualCut' && (i.detector || i.value2 !== undefined))).toBe(false);
      if (p === 1) expect(intents.every((i) => i.type === 'useEquipment')).toBe(true);
    }
    // A pending choice offers one choose per option.
    const mid = ok(use(s, 0, { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 1 }));
    expect(legalIntents(mid, 1)).toHaveLength(mid.pending!.options.length);
    expect(legalIntents(mid, 0)).toEqual([]);
  });
});
