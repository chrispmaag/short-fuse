import { describe, it, expect } from 'vitest';
import { legalIntents } from '../../src/engine/game';
import type { GameState, PlayerId } from '../../src/engine/types';
import { act, buildState, choose, cutCount, dual, expectError, isCut, ref, reveal, solo } from './helpers';

const P0 = [['2', '5', '5'], ['y3', '8', 'r9']];

/** 2p table, captain 0 to act. P0 is fixed; P1's stands vary per test. */
const table = (p1: string[][], over: Partial<Parameters<typeof buildState>[0]> = {}): GameState =>
  buildState({ stands: [P0, p1], ...over });

const ONE = [['1', '5', 'y6'], ['7', '8', 'r8']];
const BOTH = [['1', '5', '5'], ['7', '8', 'r8']];
const TWO_RED = [['1', 'r5'], ['7', 'r8']];

describe('R-scanner outcomes', () => {
  it('R-scanner exactly one target matches: that wire and the actor\'s wire are cut', () => {
    const s = act(table(ONE), dual(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    expect(isCut(s, ref(1, 0, 1))).toBe(true);
    expect(isCut(s, ref(1, 0, 0))).toBe(false);
    expect(isCut(s, ref(0, 0, 1))).toBe(true);
    expect(cutCount(s)).toBe(2);
    expect(s.mistakes).toBe(0);
    expect(s.pending).toBeNull();
    expect(s.players[0].scannerUsed).toBe(true);
    expect(s.players[1].scannerUsed).toBe(false);
    expect(s.current).toBe(1);
    expect(s.turn).toBe(2);
  });

  it('R-scanner one match and the other target red: success, no explosion', () => {
    for (const targets of [[ref(1, 1, 2), ref(1, 0, 1)], [ref(1, 0, 1), ref(1, 1, 2)]]) {
      const s = act(table(ONE), dual(0, targets, 5));
      expect(s.phase).toBe('play');
      expect(s.outcome).toBeNull();
      expect(isCut(s, ref(1, 0, 1))).toBe(true);
      expect(isCut(s, ref(1, 1, 2))).toBe(false);
      expect(s.mistakes).toBe(0);
    }
  });

  it('R-scanner both match: the teammate chooses which one is cut (scannerCut)', () => {
    const targets = [ref(1, 0, 1), ref(1, 0, 2)];
    const s = act(table(BOTH), dual(0, targets, 5));
    expect(s.pending).toEqual({ kind: 'scannerCut', chooser: 1, actor: 0, options: targets, value: 5 });
    // neither target is cut before the choice (the actor's own wire may already be)
    expect(isCut(s, ref(1, 0, 1)) || isCut(s, ref(1, 0, 2))).toBe(false);
    expect(cutCount(s)).toBeLessThanOrEqual(1);
    expect(s.players[0].scannerUsed).toBe(true);
    expect(s.phase).toBe('play');
    const done = act(s, choose(1, 1));
    expect(isCut(done, ref(1, 0, 2))).toBe(true);
    expect(isCut(done, ref(1, 0, 1))).toBe(false);
    expect(isCut(done, ref(0, 0, 1))).toBe(true);
    expect(cutCount(done)).toBe(2);
    expect(done.pending).toBeNull();
    expect(done.mistakes).toBe(0);
    expect(done.current).toBe(1);
    expect(done.turn).toBe(2);
  });

  it('R-scanner both match across the teammate\'s two stands; option 0 cuts the first target', () => {
    const targets = [ref(1, 0, 1), ref(1, 1, 0)];
    const s = act(table([['1', '5'], ['5', '8']]), dual(0, targets, 5));
    expect(s.pending?.kind).toBe('scannerCut');
    const done = act(s, choose(1, 0));
    expect(isCut(done, ref(1, 0, 1))).toBe(true);
    expect(isCut(done, ref(1, 1, 0))).toBe(false);
  });

  it('R-scanner both match uses `own` for the actor\'s wire', () => {
    const s = act(table(BOTH), dual(0, [ref(1, 0, 1), ref(1, 0, 2)], 5, { stand: 0, slot: 2 }));
    const done = act(s, choose(1, 0));
    expect(isCut(done, ref(0, 0, 2))).toBe(true);
    expect(isCut(done, ref(0, 0, 1))).toBe(false);
  });

  it('R-scanner neither matches, neither red: a mistake, then the teammate chooses where the token goes (scannerInfo)', () => {
    const targets = [ref(1, 0, 0), ref(1, 1, 0)];
    const s = act(table(ONE), dual(0, targets, 5));
    expect(s.mistakes).toBe(1);
    expect(s.pending).toEqual({ kind: 'scannerInfo', chooser: 1, actor: 0, options: targets, value: 5 });
    expect(s.infoTokens).toEqual([]);
    expect(cutCount(s)).toBe(0);
    expect(s.players[0].scannerUsed).toBe(true);

    const a = act(s, choose(1, 1));
    expect(a.infoTokens).toEqual([{ at: ref(1, 1, 0), value: 7 }]);
    expect(a.mistakes).toBe(1);
    expect(a.pending).toBeNull();
    expect(a.current).toBe(1);
    expect(a.turn).toBe(2);

    const b = act(s, choose(1, 0));
    expect(b.infoTokens).toEqual([{ at: ref(1, 0, 0), value: 1 }]);
  });

  it('R-scanner the chosen token shows the true value, yellow included', () => {
    const s = act(table(ONE), dual(0, [ref(1, 0, 2), ref(1, 0, 0)], 8));
    const done = act(s, choose(1, 0));
    expect(done.infoTokens).toEqual([{ at: ref(1, 0, 2), value: 'yellow' }]);
  });

  it('R-scanner neither matches with the detonator at limit − 1: lose immediately (detonator), no choice', () => {
    const s = act(table(ONE, { mistakes: 1 }), dual(0, [ref(1, 0, 0), ref(1, 1, 0)], 5));
    expect(s.phase).toBe('over');
    expect(s.outcome).toEqual({ result: 'lose', reason: 'detonator' });
    expect(s.pending).toBeNull();
  });

  it('R-scanner neither matches, exactly one red: no explosion, token goes automatically on the other wire', () => {
    for (const targets of [[ref(1, 0, 0), ref(1, 1, 2)], [ref(1, 1, 2), ref(1, 0, 0)]]) {
      const s = act(table(ONE), dual(0, targets, 5));
      expect(s.phase).toBe('play');
      expect(s.outcome).toBeNull();
      expect(s.pending).toBeNull();
      expect(s.mistakes).toBe(1);
      expect(s.infoTokens).toEqual([{ at: ref(1, 0, 0), value: 1 }]);
      expect(s.players[0].scannerUsed).toBe(true);
      expect(s.current).toBe(1);
    }
  });

  it('R-scanner neither matches, both red: the bomb explodes (red)', () => {
    const s = act(table(TWO_RED), dual(0, [ref(1, 0, 1), ref(1, 1, 1)], 5));
    expect(s.phase).toBe('over');
    expect(s.outcome).toEqual({ result: 'lose', reason: 'red' });
  });

  it('R-scanner both red with the detonator at limit − 1: the mistake is counted first (detonator)', () => {
    const s = act(table(TWO_RED, { mistakes: 1 }), dual(0, [ref(1, 0, 1), ref(1, 1, 1)], 5));
    expect(s.phase).toBe('over');
    expect(s.outcome).toEqual({ result: 'lose', reason: 'detonator' });
  });

  it('R-scanner the actor must still hold the named value', () => {
    expectError(table(ONE), dual(0, [ref(1, 0, 0), ref(1, 1, 0)], 7), 'VALUE_NOT_IN_HAND');
  });
});

describe('R-scanner once per game', () => {
  it('R-scanner a used scanner cannot be used again (SCANNER_USED); single cuts still work', () => {
    const s = table(ONE, { scannerUsed: [0] });
    expectError(s, dual(0, [ref(1, 0, 0), ref(1, 0, 1)], 5), 'SCANNER_USED');
    expect(act(s, dual(0, [ref(1, 0, 1)], 5)).phase).toBe('play');
  });

  it('R-scanner the scanner counts as used after a failure', () => {
    let s = act(table(ONE), dual(0, [ref(1, 0, 0), ref(1, 1, 2)], 5));
    expect(s.players[0].scannerUsed).toBe(true);
    // P1 cuts something harmless, back to P0
    s = act(s, dual(1, [ref(0, 0, 1)], 5));
    expect(s.current).toBe(0);
    expectError(s, dual(0, [ref(1, 0, 0), ref(1, 1, 0)], 8), 'SCANNER_USED');
  });

  it('R-scanner each hand has its own scanner', () => {
    const s = table(ONE, { scannerUsed: [1] });
    const next = act(s, dual(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    expect(next.players[0].scannerUsed).toBe(true);
  });
});

describe('R-scanner targets', () => {
  const threeP = () =>
    buildState({
      captain: 0,
      stands: [[['2', '5'], ['8']], [['1', '5']], [['5', '5', '9']]],
    });

  it('R-scanner both targets must be on the same teammate (BAD_TARGET)', () => {
    expectError(threeP(), dual(0, [ref(1, 0, 1), ref(2, 0, 0)], 5), 'BAD_TARGET');
  });

  it('R-scanner the same wire twice is BAD_TARGET', () => {
    expectError(table(ONE), dual(0, [ref(1, 0, 1), ref(1, 0, 1)], 5), 'BAD_TARGET');
  });

  it('R-scanner a target in your own hand is BAD_TARGET', () => {
    expectError(table(ONE), dual(0, [ref(0, 0, 0), ref(1, 0, 1)], 5), 'BAD_TARGET');
  });

  it('R-scanner a cut target is ALREADY_CUT', () => {
    const s = table([['1', '5*', '5'], ['7', '8']]);
    expectError(s, dual(0, [ref(1, 0, 1), ref(1, 0, 2)], 5), 'ALREADY_CUT');
  });

  it('R-pending 3 players: the targeted teammate is the chooser, even though it is not their turn', () => {
    const s = act(threeP(), dual(0, [ref(2, 0, 0), ref(2, 0, 1)], 5));
    expect(s.pending).toMatchObject({ kind: 'scannerCut', chooser: 2, actor: 0 });
    expectError(s, choose(1, 0), 'NOT_YOUR_TURN');
    expectError(s, choose(0, 0), 'NOT_YOUR_TURN');
    const done = act(s, choose(2, 1));
    expect(isCut(done, ref(2, 0, 1))).toBe(true);
    expect(done.current).toBe(1);
  });
});

describe('R-pending waiting for a choice', () => {
  const pendingState = () => act(table(BOTH), dual(0, [ref(1, 0, 1), ref(1, 0, 2)], 5));

  it('R-pending while a choice is open the actor can do nothing else (PENDING_CHOICE)', () => {
    const s = pendingState();
    expectError(s, dual(0, [ref(1, 1, 0)], 8), 'PENDING_CHOICE');
    expectError(s, solo(0, 5), 'PENDING_CHOICE');
    expectError(s, reveal(0), 'PENDING_CHOICE');
  });

  it('R-pending the chooser cannot take a turn action instead of choosing', () => {
    const s = pendingState();
    expectError(s, dual(1, [ref(0, 0, 0)], 1), 'PENDING_CHOICE');
  });

  it('R-pending only the chooser may choose (NOT_YOUR_TURN for the actor)', () => {
    expectError(pendingState(), choose(0, 0), 'NOT_YOUR_TURN');
  });

  it('R-pending choose with nothing pending is NO_PENDING_CHOICE', () => {
    expectError(table(ONE), choose(0, 0), 'NO_PENDING_CHOICE');
  });

  it('R-pending a bad option index is refused', () => {
    const s = pendingState();
    const r = { type: 'choose' as const, player: 1 as PlayerId, option: 2 as unknown as 0 };
    expectError(s, r, 'BAD_REF');
  });

  it('R-legal while pending: the chooser has exactly choose 0 / choose 1, everyone else nothing', () => {
    const s = pendingState();
    const mine = legalIntents(s, 1);
    expect(mine).toHaveLength(2);
    expect(mine).toEqual(expect.arrayContaining([{ type: 'choose', option: 0 }, { type: 'choose', option: 1 }]));
    expect(legalIntents(s, 0)).toEqual([]);
  });

  it('R-scanner the dual cut log lists both targets', () => {
    const s = act(table(ONE), dual(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    const e = s.log.filter((x) => x.type === 'dualCut').pop();
    expect(e).toMatchObject({ type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], success: true });
  });
});
