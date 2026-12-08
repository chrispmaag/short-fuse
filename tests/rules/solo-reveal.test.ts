import { describe, it, expect } from 'vitest';
import { applyAction, legalIntents } from '../../src/engine/game';
import { act, buildState, cutCount, dual, expectError, isCut, ref, reveal, solo } from './helpers';

describe('R-solo solo cut', () => {
  it('R-solo all four copies in hand, spread over both stands: all four are cut at once', () => {
    const s0 = buildState({ stands: [[['2', '5', '5'], ['5', '5', '9']], [['1', '7'], ['8']]] });
    const s = act(s0, solo(0, 5));
    for (const r of [ref(0, 0, 1), ref(0, 0, 2), ref(0, 1, 0), ref(0, 1, 1)]) expect(isCut(s, r)).toBe(true);
    expect(cutCount(s)).toBe(4);
    expect(s.mistakes).toBe(0);
    expect(s.current).toBe(1);
    expect(s.turn).toBe(2);
    const e = s.log.filter((x) => x.type === 'soloCut').pop();
    expect(e).toMatchObject({ type: 'soloCut', player: 0, value: 5 });
    if (e && e.type === 'soloCut') expect(e.wires).toHaveLength(4);
  });

  it('R-solo the last two copies (two already cut elsewhere) may be cut together', () => {
    const s0 = buildState({ stands: [[['5', '5', '9'], ['2']], [['5*', '7'], ['5*']]] });
    const s = act(s0, solo(0, 5));
    expect(isCut(s, ref(0, 0, 0))).toBe(true);
    expect(isCut(s, ref(0, 0, 1))).toBe(true);
    expect(isCut(s, ref(0, 0, 2))).toBe(false);
    expect(cutCount(s)).toBe(4);
  });

  it('R-solo one copy on the second stand counts too (two stands are one hand)', () => {
    const s0 = buildState({ stands: [[['2', '9'], ['9']], [['7', '9*'], ['9*']]] });
    const s = act(s0, solo(0, 9));
    expect(isCut(s, ref(0, 0, 1))).toBe(true);
    expect(isCut(s, ref(0, 1, 0))).toBe(true);
  });

  it('R-solo not allowed while a teammate still holds an uncut copy (SOLO_NOT_ALLOWED)', () => {
    const s0 = buildState({ stands: [[['5', '5', '5'], ['9']], [['5', '7'], ['8']]] });
    expectError(s0, solo(0, 5), 'SOLO_NOT_ALLOWED');
  });

  it('R-solo only 2 or 4 wires: a lone remaining wire or three remaining is SOLO_NOT_ALLOWED', () => {
    const lone = buildState({ stands: [[['2', '5'], ['9']], [['1', '7'], ['8']]] });
    expectError(lone, solo(0, 2), 'SOLO_NOT_ALLOWED');
    const three = buildState({ stands: [[['5', '5'], ['5']], [['5*', '7'], ['8']]] });
    expectError(three, solo(0, 5), 'SOLO_NOT_ALLOWED');
  });

  it('R-solo a value the actor does not hold cannot be solo cut', () => {
    const s0 = buildState({ stands: [[['2', '5'], ['9']], [['1', '7'], ['7']]] });
    expectError(s0, solo(0, 7), 'VALUE_NOT_IN_HAND');
  });

  it('R-solo yellow: every remaining yellow in hand → both cut', () => {
    const s0 = buildState({ stands: [[['y2', '5'], ['y7', '9']], [['1', '5'], ['8']]] });
    const s = act(s0, solo(0, 'yellow'));
    expect(isCut(s, ref(0, 0, 0))).toBe(true);
    expect(isCut(s, ref(0, 1, 0))).toBe(true);
    expect(cutCount(s)).toBe(2);
  });

  it('R-solo yellow: four yellows over both stands', () => {
    const s0 = buildState({ stands: [[['y1', 'y2', '5'], ['y7', '9', 'y10']], [['1', '5'], ['8']]] });
    const s = act(s0, solo(0, 'yellow'));
    expect(cutCount(s)).toBe(4);
  });

  it('R-solo yellow: refused while a teammate holds an uncut yellow', () => {
    const s0 = buildState({ stands: [[['y2', '5'], ['y7', '9']], [['1', 'y4'], ['y8']]] });
    expectError(s0, solo(0, 'yellow'), 'SOLO_NOT_ALLOWED');
  });

  it('R-solo red and out-of-range values are BAD_VALUE', () => {
    const s0 = buildState({ stands: [[['5', '5'], ['r9']], [['1', '7'], ['8']]] });
    for (const v of ['red', 0, 13] as unknown as number[]) expectError(s0, solo(0, v), 'BAD_VALUE');
  });

  it('R-turn only the current player may solo cut', () => {
    const s0 = buildState({ stands: [[['2', '7'], ['9']], [['5', '5'], ['8']]] });
    expectError(s0, solo(1, 5), 'NOT_YOUR_TURN');
  });

  it('R-legal legalIntents offers exactly the allowed solo cuts', () => {
    const s0 = buildState({ stands: [[['2', '5', '5'], ['5', '5', 'y9']], [['1', '7'], ['y8']]] });
    const solos = legalIntents(s0, 0).filter((i) => i.type === 'soloCut');
    expect(solos).toEqual([{ type: 'soloCut', value: 5 }]);
    for (const i of legalIntents(s0, 0)) expect(applyAction(s0, { ...i, player: 0 }).ok).toBe(true);
  });
});

describe('R-reveal reveal your reds', () => {
  it('R-reveal every uncut wire red: all are revealed (cut) across both stands, no explosion', () => {
    const s0 = buildState({ stands: [[['2*', 'r4'], ['r9']], [['1', '7'], ['8']]] });
    const s = act(s0, reveal(0));
    expect(isCut(s, ref(0, 0, 1))).toBe(true);
    expect(isCut(s, ref(0, 1, 0))).toBe(true);
    expect(s.phase).toBe('play');
    expect(s.outcome).toBeNull();
    expect(s.mistakes).toBe(0);
    expect(s.current).toBe(1);
    const e = s.log.filter((x) => x.type === 'revealReds').pop();
    expect(e).toMatchObject({ type: 'revealReds', player: 0 });
    if (e && e.type === 'revealReds') expect(e.wires).toHaveLength(2);
  });

  it('R-reveal refused while holding any non-red uncut wire (NOT_ALL_RED)', () => {
    expectError(buildState({ stands: [[['2', 'r4'], ['r9']], [['1', '7'], ['8']]] }), reveal(0), 'NOT_ALL_RED');
    expectError(buildState({ stands: [[['y2', 'r4'], ['r9']], [['1', '7'], ['8']]] }), reveal(0), 'NOT_ALL_RED');
    expectError(buildState({ stands: [[['2', '4'], ['9']], [['1', '7'], ['8']]] }), reveal(0), 'NOT_ALL_RED');
  });

  it('R-reveal only on your turn', () => {
    expectError(buildState({ stands: [[['2', '7'], ['9']], [['r1'], ['r8']]] }), reveal(1), 'NOT_YOUR_TURN');
  });

  it('R-legal a hand of only reds has exactly one legal intent: reveal (red can never be named)', () => {
    const s0 = buildState({ stands: [[['2*', 'r4'], ['r9']], [['1', '7'], ['8']]] });
    expect(legalIntents(s0, 0)).toEqual([{ type: 'revealReds' }]);
  });

  it('R-reveal a dual cut into a revealed red is refused (ALREADY_CUT), not an explosion', () => {
    const s0 = buildState({ stands: [[['2', '7'], ['9']], [['r1*', '7'], ['r8*']]] });
    expectError(s0, dual(0, [ref(1, 0, 0)], 7), 'ALREADY_CUT');
  });
});
