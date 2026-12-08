import { describe, expect, it } from 'vitest';
import { PRESETS } from '../../src/engine/types';
import { canRevealReds, customSetupError, heldValues, setupSummary, soloValues, totalInPlay, cutCount } from '../../src/ui/rules';
import { makeBobView, makeSetupView, makeView, slots, w } from './fixtures';

describe('derived legality', () => {
  it('held values: my uncut blue numbers ascending, then yellow', () => {
    expect(heldValues(makeView())).toEqual([1, 2, 3, 4, 'yellow']);
  });

  it('counts cut wires and totals in play', () => {
    const v = makeView();
    expect(cutCount(v, 4)).toBe(2);
    expect(cutCount(v, 1)).toBe(0);
    expect(totalInPlay(v, 4)).toBe(4);
    expect(totalInPlay(v, 'yellow')).toBe(2);
    expect(totalInPlay(v, 9)).toBe(0); // above blueMax
  });

  it('solo: only values whose remaining copies are all mine (2 or 4)', () => {
    expect(soloValues(makeView())).toEqual([4]);
  });

  it('solo: none when it is not my turn, or in setup', () => {
    expect(soloValues(makeView({ current: 1 }))).toEqual([]);
    expect(soloValues(makeSetupView())).toEqual([]);
    expect(soloValues(makeBobView())).toEqual([]);
  });

  it('solo: yellow when I hold both remaining yellows', () => {
    const v = makeView();
    v.seats[0].stands = slots([[1, 'Y2', 'Y3']], [], true);
    v.seats[1].stands = slots([[1, 1, 1]], [], false);
    expect(soloValues(v)).toContain('yellow');
    expect(soloValues(v)).not.toContain(1);
  });

  it('solo: four of a kind with none cut', () => {
    const v = makeView();
    v.seats[0].stands = slots([[2, 2, 2, 2]], [], true);
    v.seats[1].stands = slots([[1]], [], false);
    expect(soloValues(v)).toEqual([2]);
  });

  it('solo: three left is never legal', () => {
    const v = makeView();
    v.seats[0].stands = slots([[2, 2, 2]], [], true);
    v.seats[1].stands = slots([[2]], [[0, 0]], false);
    expect(soloValues(v)).toEqual([]);
  });

  it('reveal reds only when every uncut wire I hold is red', () => {
    expect(canRevealReds(makeView())).toBe(false);
    const v = makeView();
    v.seats[0].stands = slots([[1, 'R3']], [[0, 0]], true);
    expect(canRevealReds(v)).toBe(true);
    expect(canRevealReds({ ...v, current: 1 })).toBe(false);
    const allCut = makeView();
    allCut.seats[0].stands = [[{ cut: true, wire: w('R3') }]];
    expect(canRevealReds(allCut)).toBe(false);
  });
});

describe('custom setup validation', () => {
  it('accepts every preset', () => {
    for (const p of PRESETS) expect(customSetupError(p.setup)).toBeNull();
  });
  it('rejects bad values with a reason', () => {
    const ok = { blueMax: 12, red: { inPlay: 1, drawn: 2 }, yellow: { inPlay: 2, drawn: 2 } };
    expect(customSetupError(ok)).toBeNull();
    expect(customSetupError({ ...ok, blueMax: 0 })).toMatch(/Blue/);
    expect(customSetupError({ ...ok, blueMax: 13 })).toMatch(/Blue/);
    expect(customSetupError({ ...ok, blueMax: NaN })).toMatch(/Blue/);
    expect(customSetupError({ ...ok, red: { inPlay: 3, drawn: 2 } })).toMatch(/Red.*exceed/);
    expect(customSetupError({ ...ok, red: { inPlay: 1, drawn: 12 } })).toMatch(/Red/);
    expect(customSetupError({ ...ok, yellow: { inPlay: 1, drawn: 2 } })).toMatch(/even/);
    expect(customSetupError({ ...ok, yellow: { inPlay: -2, drawn: 2 } })).toMatch(/negative/);
  });
  it('summarises a setup', () => {
    expect(setupSummary({ blueMax: 12, red: { inPlay: 1, drawn: 2 }, yellow: { inPlay: 2, drawn: 2 } })).toBe('Blue 1–12 · 1 of 2 red · 2 yellow');
    expect(setupSummary(PRESETS[0].setup)).toBe('Blue 1–6 · no red · no yellow');
  });
});
