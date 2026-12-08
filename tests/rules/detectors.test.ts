import { describe, it, expect } from 'vitest';
import { EQUIPMENT } from '../../src/engine/types';
import type { GameState, LogEntry } from '../../src/engine/types';
import { act, buildState, choose, cutCount, cutThen, detect, expectError, isCut, ref, useEq } from './helpers';
import type { Fixture } from './helpers';

/** P0 (captain, to act): s0 [2 5 5]  s1 [y3 8 r9]  — holds 2, 5, 8, yellow. */
const P0 = [['2', '5', '5'], ['y3', '8', 'r9']];
const ALL = ['tripleScanner', 'standSweep', 'eitherOrProbe', 'shockAbsorber'];

/** P1's stands vary; the cards are unlocked through an extra cut stand appended to P1 (index 2). */
const det = (p1: string[][], cards: string[] = ALL, over: Partial<Fixture> = {}): GameState =>
  buildState({
    stands: [P0, p1],
    equipment: cards,
    unlock: cards.map((c) => EQUIPMENT.find((e) => e.id === c.replace('!', ''))!.value),
    ...over,
  });

const used = (s: GameState, id: string) => (s.equipment ?? []).find((c) => c.id === id)?.used;
function lastCut(s: GameState): Extract<LogEntry, { type: 'dualCut' }> {
  const e = [...s.log].reverse().find((x) => x.type === 'dualCut');
  if (!e) throw new Error('no dualCut entry');
  return e as Extract<LogEntry, { type: 'dualCut' }>;
}
const sorted = <T>(xs: T[]) => [...xs].map((x) => JSON.stringify(x)).sort();
const shock = (s: GameState) => act(s, useEq(0, { id: 'shockAbsorber' }));

// ---------------------------------------------------------------------------
describe('R-eq-tripleScanner', () => {
  const T3 = [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)];

  it('R-eq-tripleScanner one match: that wire and the actor\'s wire are cut; the card (not the Dual Scanner) is spent', () => {
    const s = cutThen(det([['1', '5', '7'], ['8', '10']]), detect(0, T3, 5, { detector: 'triple' }));
    expect(isCut(s, ref(1, 0, 1))).toBe(true);
    expect(isCut(s, ref(0, 0, 1))).toBe(true);
    expect(cutCount(s) - cutCount(det([['1', '5', '7'], ['8', '10']]))).toBe(2);
    expect(used(s, 'tripleScanner')).toBe(true);
    expect(s.players[0].scannerUsed).toBe(false);
    expect(lastCut(s)).toMatchObject({ success: true, detector: 'triple', equipment: ['tripleScanner'], targets: T3 });
    expect(s.current).toBe(1);
  });

  it('R-detectors two matches: the teammate chooses among the matching targets only; nothing is cut before', () => {
    const before = det([['5', '5', '7'], ['8']]);
    const s = act(before, detect(0, T3, 5, { detector: 'triple' }));
    expect(s.pending).toMatchObject({ kind: 'scannerCut', chooser: 1, actor: 0, value: 5 });
    expect(sorted(s.pending!.options)).toEqual(sorted([ref(1, 0, 0), ref(1, 0, 1)]));
    expect(cutCount(s)).toBe(cutCount(before));
    const i = s.pending!.options.findIndex((o) => o.slot === 1);
    const done = cutThen(s, choose(1, i));
    expect(isCut(done, ref(1, 0, 1))).toBe(true);
    expect(isCut(done, ref(1, 0, 0))).toBe(false);
    expect(isCut(done, ref(0, 0, 1))).toBe(true);
    expect(done.current).toBe(1);
  });

  it('R-detectors three matches: three options; option 2 is accepted', () => {
    const s = act(det([['5', '5', '5'], ['8']]), detect(0, T3, 5, { detector: 'triple' }));
    expect(s.pending!.options).toHaveLength(3);
    const done = act(s, choose(1, 2));
    expect(isCut(done, s.pending!.options[2])).toBe(true);
    expectError(s, choose(1, 3), 'BAD_REF');
  });

  it('R-detectors no match, none red: a mistake and the teammate picks the token among all three', () => {
    const s = act(det([['1', '6', '7'], ['8']]), detect(0, T3, 5, { detector: 'triple' }));
    expect(s.mistakes).toBe(1);
    expect(s.pending).toMatchObject({ kind: 'scannerInfo', chooser: 1 });
    expect(s.pending!.options).toHaveLength(3);
    const done = act(s, choose(1, s.pending!.options.findIndex((o) => o.slot === 2)));
    expect(done.infoTokens).toEqual([{ at: ref(1, 0, 2), value: 7 }]);
    expect(used(done, 'tripleScanner')).toBe(true);
  });

  it('R-detectors no match, one red among three: the choice offers only the two non-red targets', () => {
    const s = act(det([['1', 'r4', '7'], ['8']]), detect(0, T3, 5, { detector: 'triple' }));
    expect(s.mistakes).toBe(1);
    expect(s.phase).toBe('play');
    expect(sorted(s.pending!.options)).toEqual(sorted([ref(1, 0, 0), ref(1, 0, 2)]));
  });

  it('R-detectors no match, exactly one non-red: it gets the token automatically', () => {
    const s = act(det([['r1', 'r4', '7'], ['8']]), detect(0, T3, 5, { detector: 'triple' }));
    expect(s.pending).toBeNull();
    expect(s.mistakes).toBe(1);
    expect(s.infoTokens).toEqual([{ at: ref(1, 0, 2), value: 7 }]);
    expect(s.phase).toBe('play');
  });

  it('R-detectors no match, all red: the bomb explodes', () => {
    const s = act(det([['r1', 'r4', 'r7'], ['8']]), detect(0, T3, 5, { detector: 'triple' }));
    expect(s.outcome).toEqual({ result: 'lose', reason: 'red' });
  });

  it('R-detectors no match at the limit − 1: detonator loss first', () => {
    const s = act(det([['r1', 'r4', 'r7'], ['8']], ALL, { mistakes: 1 }), detect(0, T3, 5, { detector: 'triple' }));
    expect(s.outcome).toEqual({ result: 'lose', reason: 'detonator' });
  });

  it('R-eq-tripleScanner targets may span the teammate\'s two stands', () => {
    const s = act(det([['1', '5'], ['8']]), detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 1, 0)], 8, { detector: 'triple' }));
    expect(isCut(s, ref(1, 1, 0))).toBe(true);
  });

  it('R-eq-tripleScanner exactly three targets', () => {
    const s = det([['1', '5', '7'], ['8', '10']]);
    expectError(s, detect(0, [ref(1, 0, 0), ref(1, 0, 1)], 5, { detector: 'triple' }), 'BAD_TARGET');
    expectError(s, detect(0, [...T3, ref(1, 1, 0)], 5, { detector: 'triple' }), 'BAD_TARGET');
  });

  it('R-eq-tripleScanner yellow is refused (value or value2)', () => {
    const s = det([['1', '5', 'y7'], ['8']]);
    expectError(s, detect(0, T3, 'yellow', { detector: 'triple' }), 'BAD_VALUE');
    expectError(s, detect(0, T3, 5, { detector: 'triple', value2: 'yellow' }), 'BAD_VALUE');
  });

  it('R-eq-tripleScanner the card must be on the board, unlocked and unused', () => {
    const p1 = [['1', '5', '7'], ['8']];
    const t = detect(0, T3, 5, { detector: 'triple' });
    expectError(det(p1, ['standSweep']), t, 'NO_SUCH_EQUIPMENT');
    expectError(buildState({ stands: [P0, p1], equipment: ['tripleScanner'] }), t, 'EQUIPMENT_LOCKED');
    expectError(det(p1, ['!tripleScanner']), t, 'EQUIPMENT_USED');
  });

  it('R-detectors targets on two different teammates are refused (3p)', () => {
    const s = buildState({
      stands: [[['2', '5'], ['8']], [['1', '5']], [['5', '9']]],
      equipment: ['tripleScanner'],
      unlock: [3],
    });
    expectError(s, detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(2, 0, 0)], 5, { detector: 'triple' }), 'BAD_TARGET');
  });

  it('R-eq-tripleScanner only on your own turn', () => {
    expectError(det([['1', '5', '7'], ['8']]), detect(1, [ref(0, 0, 0), ref(0, 0, 1), ref(0, 0, 2)], 5, { detector: 'triple' }), 'NOT_YOUR_TURN');
  });
});

// ---------------------------------------------------------------------------
describe('R-eq-standSweep', () => {
  it('R-eq-standSweep every uncut wire of one stand: one match is cut', () => {
    const s = act(det([['1', '5'], ['7', '8', '10']]), detect(0, [ref(1, 1, 0), ref(1, 1, 1), ref(1, 1, 2)], 8, { detector: 'sweep' }));
    expect(isCut(s, ref(1, 1, 1))).toBe(true);
    expect(isCut(s, ref(0, 1, 1))).toBe(true);
    expect(used(s, 'standSweep')).toBe(true);
    expect(lastCut(s)).toMatchObject({ detector: 'sweep', equipment: ['standSweep'] });
  });

  it('R-eq-standSweep cut wires on the stand are left out; listing them is refused', () => {
    const p1 = [['1', '5'], ['7', '8*', '10']];
    const ok = act(det(p1), detect(0, [ref(1, 1, 0), ref(1, 1, 2)], 5, { detector: 'sweep' }));
    expect(ok.mistakes).toBe(1);
    expectError(det(p1), detect(0, [ref(1, 1, 0), ref(1, 1, 1), ref(1, 1, 2)], 5, { detector: 'sweep' }), 'ALREADY_CUT');
  });

  it('R-eq-standSweep a single remaining wire is a valid sweep', () => {
    const s = act(det([['1*', '5'], ['7', '8']]), detect(0, [ref(1, 0, 1)], 5, { detector: 'sweep' }));
    expect(isCut(s, ref(1, 0, 1))).toBe(true);
    expect(used(s, 'standSweep')).toBe(true);
  });

  it('R-eq-standSweep missing a wire of the stand, or spanning two stands, is refused', () => {
    const s = det([['1', '5'], ['7', '8', '10']]);
    expectError(s, detect(0, [ref(1, 1, 0), ref(1, 1, 1)], 8, { detector: 'sweep' }), 'BAD_TARGET');
    expectError(s, detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 1, 0), ref(1, 1, 1), ref(1, 1, 2)], 8, { detector: 'sweep' }), 'BAD_TARGET');
  });

  it('R-eq-standSweep yellow is refused', () => {
    expectError(det([['1', 'y5'], ['7']]), detect(0, [ref(1, 0, 0), ref(1, 0, 1)], 'yellow', { detector: 'sweep' }), 'BAD_VALUE');
  });

  it('R-eq-standSweep two matches open a choice among them', () => {
    const s = act(det([['1', '5', '5', '9'], ['7']]), detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2), ref(1, 0, 3)], 5, { detector: 'sweep' }));
    expect(s.pending?.kind).toBe('scannerCut');
    expect(sorted(s.pending!.options)).toEqual(sorted([ref(1, 0, 1), ref(1, 0, 2)]));
  });
});

// ---------------------------------------------------------------------------
describe('R-eq-eitherOrProbe', () => {
  const P1 = [['1', '5', 'y6'], ['7', '8', 'r8']];

  it('R-eq-eitherOrProbe a match on the second value cuts the actor\'s wire of THAT value', () => {
    const s = act(det(P1), detect(0, [ref(1, 1, 1)], 5, { value2: 8 }));
    expect(isCut(s, ref(1, 1, 1))).toBe(true);
    expect(isCut(s, ref(0, 1, 1))).toBe(true);
    expect(isCut(s, ref(0, 0, 1))).toBe(false);
    expect(used(s, 'eitherOrProbe')).toBe(true);
    expect(lastCut(s)).toMatchObject({ success: true, value: 5, value2: 8, equipment: ['eitherOrProbe'] });
  });

  it('R-eq-eitherOrProbe yellow is allowed as one of the two values', () => {
    const s = act(det(P1), detect(0, [ref(1, 0, 2)], 5, { value2: 'yellow' }));
    expect(isCut(s, ref(1, 0, 2))).toBe(true);
    expect(isCut(s, ref(0, 1, 0))).toBe(true);
  });

  it('R-eq-eitherOrProbe a miss is an ordinary miss and the card is still spent', () => {
    const s = act(det(P1), detect(0, [ref(1, 1, 0)], 5, { value2: 8 }));
    expect(s.mistakes).toBe(1);
    expect(s.infoTokens).toEqual([{ at: ref(1, 1, 0), value: 7 }]);
    expect(used(s, 'eitherOrProbe')).toBe(true);
  });

  it('R-eq-eitherOrProbe both values must be held, and different', () => {
    expectError(det(P1), detect(0, [ref(1, 1, 0)], 5, { value2: 7 }), 'VALUE_NOT_IN_HAND');
    expectError(det(P1), detect(0, [ref(1, 1, 0)], 7, { value2: 5 }), 'VALUE_NOT_IN_HAND');
    expectError(det(P1), detect(0, [ref(1, 1, 0)], 5, { value2: 5 }), 'BAD_VALUE');
    expectError(det(P1), detect(0, [ref(1, 1, 0)], 5, { value2: 'red' as unknown as number }), 'BAD_VALUE');
  });

  it('R-eq-eitherOrProbe needs the card (NO_SUCH_EQUIPMENT / EQUIPMENT_LOCKED)', () => {
    expectError(det(P1, ['tripleScanner']), detect(0, [ref(1, 1, 0)], 5, { value2: 8 }), 'NO_SUCH_EQUIPMENT');
    expectError(buildState({ stands: [P0, P1], equipment: ['eitherOrProbe'] }), detect(0, [ref(1, 1, 0)], 5, { value2: 8 }), 'EQUIPMENT_LOCKED');
  });

  it('R-eq-eitherOrProbe with the Dual Scanner: two matches of different values; the actor cuts a wire of the chosen value', () => {
    const s = act(det(P1), detect(0, [ref(1, 0, 1), ref(1, 1, 1)], 5, { value2: 8 }));
    expect(s.pending).toMatchObject({ kind: 'scannerCut', value: 5, value2: 8 });
    expect(s.players[0].scannerUsed).toBe(true);
    expect(used(s, 'eitherOrProbe')).toBe(true);
    const done = act(s, choose(1, s.pending!.options.findIndex((o) => o.stand === 1)));
    expect(isCut(done, ref(1, 1, 1))).toBe(true);
    expect(isCut(done, ref(0, 1, 1))).toBe(true);
    expect(isCut(done, ref(0, 0, 1))).toBe(false);
    expect(isCut(done, ref(1, 0, 1))).toBe(false);
  });

  it('R-eq-eitherOrProbe with the explicit scanner detector', () => {
    const s = act(det(P1), detect(0, [ref(1, 0, 0), ref(1, 1, 1)], 5, { detector: 'scanner', value2: 8 }));
    expect(isCut(s, ref(1, 1, 1))).toBe(true);
    expect(isCut(s, ref(0, 1, 1))).toBe(true);
  });

  it('R-eq-eitherOrProbe with the Triple Scanner: both cards are spent', () => {
    const s = act(det(P1), detect(0, [ref(1, 1, 0), ref(1, 1, 1), ref(1, 1, 2)], 2, { detector: 'triple', value2: 8 }));
    expect(isCut(s, ref(1, 1, 1))).toBe(true);
    expect(isCut(s, ref(0, 1, 1))).toBe(true);
    expect(used(s, 'tripleScanner')).toBe(true);
    expect(used(s, 'eitherOrProbe')).toBe(true);
    expect([...(lastCut(s).equipment ?? [])].sort()).toEqual(['eitherOrProbe', 'tripleScanner']);
  });

  it('R-eq-eitherOrProbe with the Stand Sweep', () => {
    const s = cutThen(det(P1), detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)], 2, { detector: 'sweep', value2: 5 }));
    expect(isCut(s, ref(1, 0, 1))).toBe(true);
    expect(isCut(s, ref(0, 0, 1))).toBe(true);
    expect(used(s, 'standSweep')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('R-detectors with the Shock Absorber', () => {
  it('R-detectors Shock Absorber + Dual Scanner, two non-red misses: no mistake, the teammate picks the token', () => {
    const s = act(shock(det([['1', '6'], ['7']], ALL, { mistakes: 1 })), detect(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    expect(s.mistakes).toBe(1);
    expect(s.phase).toBe('play');
    expect(s.pending?.kind).toBe('scannerInfo');
    const done = act(s, choose(1, 0));
    expect(done.infoTokens).toHaveLength(1);
    expect(done.mistakes).toBe(1);
  });

  it('R-detectors Shock Absorber + Dual Scanner, one red: no mistake, the token goes on the other automatically', () => {
    const s = act(shock(det([['1', 'r6'], ['7']])), detect(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    expect(s.mistakes).toBe(0);
    expect(s.pending).toBeNull();
    expect(s.infoTokens).toEqual([{ at: ref(1, 0, 0), value: 1 }]);
    expect(isCut(s, ref(1, 0, 1))).toBe(false);
  });

  it('R-detectors Shock Absorber + Dual Scanner, both red: nothing happens, reds stay hidden', () => {
    const s = act(shock(det([['r1', 'r6'], ['7']])), detect(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    expect(s.phase).toBe('play');
    expect(s.outcome).toBeNull();
    expect(s.mistakes).toBe(0);
    expect(s.infoTokens).toEqual([]);
    expect(isCut(s, ref(1, 0, 0)) || isCut(s, ref(1, 0, 1))).toBe(false);
    expect(s.players[0].scannerUsed).toBe(true);
    expect(s.current).toBe(1);
  });

  it('R-detectors Shock Absorber + Triple Scanner, all red: nothing happens', () => {
    const s = act(shock(det([['r1', 'r4', 'r7'], ['8']])), detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)], 5, { detector: 'triple' }));
    expect(s.phase).toBe('play');
    expect(s.mistakes).toBe(0);
    expect(cutCount(s)).toBe(cutCount(det([['r1', 'r4', 'r7'], ['8']])));
    expect(used(s, 'tripleScanner')).toBe(true);
  });

  it('R-detectors Shock Absorber + Triple Scanner, one red: choice among the two non-red, no mistake', () => {
    const s = act(shock(det([['1', 'r4', '7'], ['8']])), detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)], 5, { detector: 'triple' }));
    expect(s.mistakes).toBe(0);
    expect(sorted(s.pending!.options)).toEqual(sorted([ref(1, 0, 0), ref(1, 0, 2)]));
  });

  it('R-detectors Shock Absorber does not change a success', () => {
    const s = act(shock(det([['1', '5'], ['7']])), detect(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    expect(isCut(s, ref(1, 0, 1))).toBe(true);
    expect(s.mistakes).toBe(0);
  });
});

// ---------------------------------------------------------------------------
describe('R-detectors detector selection', () => {
  const P1 = [['1', '5', '7'], ['8', '10']];

  it('R-detectors explicit scanner detector = Dual Scanner; needs exactly 2 targets', () => {
    const s = act(det(P1), detect(0, [ref(1, 0, 0), ref(1, 0, 1)], 5, { detector: 'scanner' }));
    expect(s.players[0].scannerUsed).toBe(true);
    expect(lastCut(s).detector).toBe('scanner');
    expectError(det(P1), detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)], 5, { detector: 'scanner' }), 'BAD_TARGET');
    expectError(det(P1, ALL, { scannerUsed: [0] }), detect(0, [ref(1, 0, 0), ref(1, 0, 1)], 5, { detector: 'scanner' }), 'SCANNER_USED');
  });

  it('R-detectors a sweep of your own stand is refused (BAD_TARGET)', () => {
    expectError(det(P1), detect(0, [ref(0, 0, 0), ref(0, 0, 1), ref(0, 0, 2)], 5, { detector: 'sweep' }), 'BAD_TARGET');
  });

  it('R-detectors three targets without a detector are refused', () => {
    expectError(det(P1), detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)], 5), 'BAD_TARGET');
  });

  it('R-detectors a detector card spent on a miss stays spent', () => {
    const s = act(det(P1), detect(0, [ref(1, 0, 0), ref(1, 0, 2), ref(1, 1, 1)], 2, { detector: 'triple' }));
    expect(s.mistakes).toBe(1);
    expect(used(s, 'tripleScanner')).toBe(true);
  });
});
