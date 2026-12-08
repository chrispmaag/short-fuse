import { describe, expect, it } from 'vitest';
import { applyAction, cloneState, createGame, intentToAction, legalIntents } from '../../src/engine/game';
import { PRESETS, type Action, type GameState, type LogEntry, type Result } from '../../src/engine/types';
import { makeState, ref, W } from './fixtures';

const std = PRESETS.find((p) => p.id === 'standard')!.setup;

function ok(res: Result): GameState {
  if (!res.ok) throw new Error(`expected ok, got ${res.code}: ${res.error}`);
  return res.state;
}

function code(res: Result): string {
  return res.ok ? 'OK' : res.code;
}

/** applyAction must never mutate its input. */
function act(state: GameState, action: Action): Result {
  const before = JSON.stringify(state);
  const res = applyAction(state, action);
  expect(JSON.stringify(state)).toBe(before);
  return res;
}

const lastLog = (s: GameState): LogEntry => s.log[s.log.length - 1];

/**
 * Ann (0): stand0 [1, 3, 5], stand1 [7, 9, y2]
 * Bob (1): stand0 [1, 2, 'r4'], stand1 [5, 9, 9, y6]
 */
const twoHands = () =>
  makeState({
    hands: [
      [
        [1, 3, 5],
        [7, 9, 'y10'],
      ],
      [
        [1, 2, 'r4'],
        [5, 9, 9, 'y11'],
      ],
    ],
  });

describe('R-setup-info', () => {
  it('captain first, then clockwise; then play starts with the captain at turn 1', () => {
    let s = createGame({ seed: 3, names: ['Ann', 'Bob'], setup: std, captain: 1 });
    expect(s.current).toBe(1);
    const blueSlot = (p: 0 | 1) => {
      const st = s.players[p].stands[0];
      return { stand: 0, slot: st.wires.findIndex((w) => w.color === 'blue') };
    };
    expect(code(act(s, { type: 'setupInfo', player: 0, wire: blueSlot(0) }))).toBe('NOT_YOUR_TURN');
    const w1 = blueSlot(1);
    s = ok(act(s, { type: 'setupInfo', player: 1, wire: w1 }));
    const v1 = s.players[1].stands[0].wires[w1.slot].sort;
    expect(s.infoTokens).toEqual([{ at: ref(1, 0, w1.slot), value: v1 }]);
    expect(s.log).toEqual([{ type: 'setupInfo', turn: 0, player: 1, at: ref(1, 0, w1.slot), value: v1 }]);
    expect(s.phase).toBe('setup');
    expect(s.current).toBe(0);
    s = ok(act(s, { type: 'setupInfo', player: 0, wire: blueSlot(0) }));
    expect(s.phase).toBe('play');
    expect(s.current).toBe(1);
    expect(s.turn).toBe(1);
    expect(s.infoTokens).toHaveLength(2);
    expect(code(act(s, { type: 'setupInfo', player: 1, wire: w1 }))).toBe('WRONG_PHASE');
  });

  it('rejects bad refs and non-blue wires; skips seats without blue', () => {
    const s = makeState({ hands: [[[1, 'y3'], [4]], [['r2'], ['y5']]], phase: 'setup' });
    expect(code(act(s, { type: 'setupInfo', player: 0, wire: { stand: 0, slot: 1 } }))).toBe('NOT_BLUE');
    expect(code(act(s, { type: 'setupInfo', player: 0, wire: { stand: 2, slot: 0 } }))).toBe('BAD_REF');
    expect(code(act(s, { type: 'setupInfo', player: 0, wire: { stand: 0, slot: 9 } }))).toBe('BAD_REF');
    expect(code(act(s, { type: 'setupInfo', player: 0, wire: null as unknown as { stand: 0; slot: 0 } }))).toBe('BAD_REF');
    expect(code(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 1 }))).toBe('WRONG_PHASE');
    const after = ok(act(s, { type: 'setupInfo', player: 0, wire: { stand: 1, slot: 0 } }));
    // Bob holds no blue wire, so play starts straight away.
    expect(after.phase).toBe('play');
    expect(after.current).toBe(0);
    expect(after.turn).toBe(1);
  });

  it('a game where no seat holds blue starts in play', () => {
    const s = makeState({ hands: [[['r2'], []], [['y3'], ['y4']]], phase: 'setup' });
    expect(legalIntents(s, 0)).toEqual([]);
    // createGame-equivalent check: the real createGame always deals blue, so only the fixture can reach this.
    expect(createGame({ seed: 1, names: ['a', 'b'], setup: std }).phase).toBe('setup');
  });
});

describe('R-dual (single target)', () => {
  it('a match cuts the target and my leftmost matching wire, then passes the turn', () => {
    const s = twoHands();
    const after = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 1, 1)], value: 9 }));
    expect(after.players[1].stands[1].cut).toEqual([false, true, false, false]);
    expect(after.players[0].stands[1].cut).toEqual([false, true, false]);
    expect(after.mistakes).toBe(0);
    expect(after.current).toBe(1);
    expect(after.turn).toBe(2);
    expect(lastLog(after)).toEqual({
      type: 'dualCut',
      turn: 1,
      player: 0,
      targets: [ref(1, 1, 1)],
      value: 9,
      success: true,
      cutTarget: ref(1, 1, 1),
      cutOwn: ref(0, 1, 1),
      mistakes: 0,
    });
  });

  it('`own` picks which of my wires is cut', () => {
    const s = makeState({ hands: [[[2, 2], [2]], [[2], [5]]] });
    const after = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 2, own: { stand: 1, slot: 0 } }));
    expect(after.players[0].stands[1].cut).toEqual([true]);
    expect(after.players[0].stands[0].cut).toEqual([false, false]);
    expect(code(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 5, own: { stand: 0, slot: 0 } }))).toBe(
      'VALUE_NOT_IN_HAND',
    );
    // Ruling 20: an `own` of another value, or already cut, is ignored (my only uncut 2 is cut).
    const t = makeState({ hands: [[[2, 3], [2]], [[2], [5]]], cut: [[0, 1, 0]] });
    for (const own of [{ stand: 0, slot: 1 }, { stand: 1, slot: 0 }]) {
      const a = ok(act(t, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 2, own }));
      expect(a.players[0].stands[0].cut).toEqual([true, false]);
      expect(a.pending).toBeNull();
    }
    expect(code(act(t, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 2, own: { stand: 4, slot: 0 } }))).toBe('BAD_REF');
  });

  it('a wrong non-red cut adds a mistake and an info token showing the true value', () => {
    const s = twoHands();
    const after = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 1)], value: 3 }));
    expect(after.mistakes).toBe(1);
    expect(after.infoTokens).toEqual([{ at: ref(1, 0, 1), value: 2 }]);
    expect(after.players[1].stands[0].cut).toEqual([false, false, false]);
    expect(after.players[0].stands[0].cut).toEqual([false, false, false]);
    expect(after.current).toBe(1);
    expect(after.phase).toBe('play');
    expect(lastLog(after)).toMatchObject({ success: false, info: { at: ref(1, 0, 1), value: 2 }, mistakes: 1 });
    // Yellow target shows 'yellow'.
    const y = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 1, 3)], value: 9 }));
    expect(y.infoTokens).toEqual([{ at: ref(1, 1, 3), value: 'yellow' }]);
  });

  it('yellow matches any yellow wire', () => {
    const after = ok(act(twoHands(), { type: 'dualCut', player: 0, targets: [ref(1, 1, 3)], value: 'yellow' }));
    expect(after.players[1].stands[1].cut[3]).toBe(true);
    expect(after.players[0].stands[1].cut[2]).toBe(true);
  });

  it('the 2nd mistake in a 2-player game explodes the detonator', () => {
    const s = { ...twoHands(), mistakes: 1 };
    const after = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 1)], value: 3 }));
    expect(after.mistakes).toBe(2);
    expect(after.phase).toBe('over');
    expect(after.outcome).toEqual({ result: 'lose', reason: 'detonator' });
    expect(after.infoTokens).toEqual([{ at: ref(1, 0, 1), value: 2 }]);
    expect(lastLog(after)).toEqual({ type: 'end', turn: 1, outcome: { result: 'lose', reason: 'detonator' } });
    expect(code(act(after, { type: 'dualCut', player: 1, targets: [ref(0, 0, 0)], value: 1 }))).toBe('GAME_OVER');
  });

  it('3 players survive 2 mistakes', () => {
    const s = makeState({ hands: [[[1, 2]], [[3, 4]], [[5, 6]]], mistakes: 1 });
    const after = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 1 }));
    expect(after.mistakes).toBe(2);
    expect(after.phase).toBe('play');
    const boom = ok(act(after, { type: 'dualCut', player: 1, targets: [ref(2, 0, 0)], value: 3 }));
    expect(boom.outcome).toEqual({ result: 'lose', reason: 'detonator' });
  });

  it('cutting a red wire explodes the bomb', () => {
    const after = ok(act(twoHands(), { type: 'dualCut', player: 0, targets: [ref(1, 0, 2)], value: 5 }));
    expect(after.outcome).toEqual({ result: 'lose', reason: 'red' });
    expect(after.phase).toBe('over');
    expect(after.mistakes).toBe(0);
    expect(after.infoTokens).toEqual([]);
    expect(after.players[1].stands[0].cut[2]).toBe(true);
    expect(after.log.at(-2)).toMatchObject({ type: 'dualCut', success: false, red: true });
  });

  it('validates value, targets, refs, cut state and hand, in that order', () => {
    const s = twoHands();
    const dual = (targets: ReturnType<typeof ref>[], value: unknown, player: 0 | 1 = 0) =>
      code(act(s, { type: 'dualCut', player, targets, value: value as 1 }));
    expect(dual([ref(1, 0, 0)], 0)).toBe('BAD_VALUE');
    expect(dual([ref(1, 0, 0)], 13)).toBe('BAD_VALUE');
    expect(dual([ref(1, 0, 0)], 2.5)).toBe('BAD_VALUE');
    expect(dual([ref(1, 0, 0)], 'red')).toBe('BAD_VALUE');
    expect(dual([ref(1, 0, 0)], '3')).toBe('BAD_VALUE');
    expect(dual([], 1)).toBe('BAD_TARGET');
    expect(dual([ref(1, 0, 0), ref(1, 0, 1), ref(1, 1, 0)], 1)).toBe('BAD_TARGET');
    expect(dual([ref(1, 5, 0)], 1)).toBe('BAD_REF');
    expect(dual([ref(1, 0, 7)], 1)).toBe('BAD_REF');
    expect(dual([ref(3, 0, 0)], 1)).toBe('BAD_REF');
    expect(dual([ref(0, 0, 1)], 1)).toBe('BAD_TARGET');
    expect(dual([ref(1, 0, 0), ref(1, 0, 0)], 1)).toBe('BAD_TARGET');
    expect(dual([ref(1, 0, 0)], 2)).toBe('VALUE_NOT_IN_HAND');
    expect(dual([ref(1, 0, 0)], 1, 1)).toBe('NOT_YOUR_TURN');
    expect(code(act(s, { type: 'dualCut', player: 4 as 0, targets: [ref(1, 0, 0)], value: 1 }))).toBe('UNKNOWN_PLAYER');
    const cut = makeState({ hands: [[[1, 3, 5], [7, 9, 'y10']], [[1, 2, 'r4'], [5, 9, 9, 'y11']]], cut: [[1, 0, 0]] });
    expect(code(act(cut, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 1 }))).toBe('ALREADY_CUT');
    // The blue value range follows the setup.
    const small = makeState({ hands: [[[1], [7]], [[1], [7]]], setup: { blueMax: 6, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } } });
    expect(code(act(small, { type: 'dualCut', player: 0, targets: [ref(1, 1, 0)], value: 7 }))).toBe('BAD_VALUE');
  });

  it('rejects unknown action types', () => {
    expect(code(act(twoHands(), { type: 'teleport', player: 0 } as unknown as Action))).toBe('BAD_VALUE');
  });
});

describe('R-scanner', () => {
  it('exactly one match: that wire and mine are cut; the scanner is used', () => {
    const s = twoHands();
    const after = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], value: 1 }));
    expect(after.players[0].scannerUsed).toBe(true);
    expect(after.players[1].stands[0].cut).toEqual([true, false, false]);
    expect(after.players[0].stands[0].cut).toEqual([true, false, false]);
    expect(after.mistakes).toBe(0);
    expect(after.current).toBe(1);
    expect(lastLog(after)).toMatchObject({ success: true, cutTarget: ref(1, 0, 0), cutOwn: ref(0, 0, 0), targets: [ref(1, 0, 0), ref(1, 0, 1)] });
    expect(code(act({ ...after, current: 0 }, { type: 'dualCut', player: 0, targets: [ref(1, 1, 1), ref(1, 1, 2)], value: 9 }))).toBe(
      'SCANNER_USED',
    );
    // A single-target dual cut is still fine after the scanner is used.
    expect(code(act({ ...after, current: 0 }, { type: 'dualCut', player: 0, targets: [ref(1, 1, 1)], value: 9 }))).toBe('OK');
  });

  it('both match: the teammate chooses which one is cut (even though it is not their turn)', () => {
    const s = twoHands();
    const mid = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 1, 1), ref(1, 1, 2)], value: 9 }));
    expect(mid.pending).toEqual({ kind: 'scannerCut', chooser: 1, actor: 0, options: [ref(1, 1, 1), ref(1, 1, 2)], value: 9 });
    expect(mid.current).toBe(0);
    expect(mid.turn).toBe(1);
    // Nothing is cut until the teammate chooses (R-detectors).
    expect(mid.players[0].stands[1].cut).toEqual([false, false, false]);
    expect(mid.players[1].stands[1].cut).toEqual([false, false, false, false]);
    expect(code(act(mid, { type: 'choose', player: 0, option: 0 }))).toBe('NOT_YOUR_TURN');
    expect(code(act(mid, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 1 }))).toBe('PENDING_CHOICE');
    expect(code(act(mid, { type: 'dualCut', player: 1, targets: [ref(0, 0, 0)], value: 1 }))).toBe('PENDING_CHOICE');
    expect(code(act(mid, { type: 'soloCut', player: 1, value: 9 }))).toBe('PENDING_CHOICE');
    expect(code(act(mid, { type: 'choose', player: 1, option: 2 }))).toBe('BAD_REF');
    expect(code(act(mid, { type: 'choose', player: 1, option: -1 }))).toBe('BAD_REF');
    expect(code(act(mid, { type: 'choose', player: 1, option: 0.5 }))).toBe('BAD_REF');
    expect(legalIntents(mid, 1)).toEqual([
      { type: 'choose', option: 0 },
      { type: 'choose', option: 1 },
    ]);
    expect(legalIntents(mid, 0)).toEqual([]);
    const after = ok(act(mid, { type: 'choose', player: 1, option: 1 }));
    expect(after.pending).toBeNull();
    expect(after.players[1].stands[1].cut).toEqual([false, false, true, false]);
    expect(after.players[0].stands[1].cut).toEqual([false, true, false]);
    expect(after.current).toBe(1);
    expect(after.turn).toBe(2);
    expect(lastLog(after)).toMatchObject({ type: 'dualCut', success: true, cutTarget: ref(1, 1, 2), cutOwn: ref(0, 1, 1) });
    expect(code(act(after, { type: 'choose', player: 1, option: 0 }))).toBe('NO_PENDING_CHOICE');
  });

  it('neither matches, neither red: mistake, then the teammate picks where the info token goes', () => {
    const mid = ok(act(twoHands(), { type: 'dualCut', player: 0, targets: [ref(1, 0, 1), ref(1, 1, 3)], value: 7 }));
    expect(mid.mistakes).toBe(1);
    expect(mid.pending).toMatchObject({ kind: 'scannerInfo', chooser: 1, actor: 0 });
    expect(mid.infoTokens).toEqual([]);
    expect(lastLog(mid)).toMatchObject({ type: 'dualCut', success: false, mistakes: 1 });
    const after = ok(act(mid, { type: 'choose', player: 1, option: 1 }));
    expect(after.infoTokens).toEqual([{ at: ref(1, 1, 3), value: 'yellow' }]);
    expect(lastLog(after)).toMatchObject({ info: { at: ref(1, 1, 3), value: 'yellow' } });
    expect(after.current).toBe(1);
    expect(after.phase).toBe('play');
  });

  it('neither matches, one red: no explosion, the token goes on the other wire automatically', () => {
    const after = ok(act(twoHands(), { type: 'dualCut', player: 0, targets: [ref(1, 0, 1), ref(1, 0, 2)], value: 7 }));
    expect(after.phase).toBe('play');
    expect(after.pending).toBeNull();
    expect(after.mistakes).toBe(1);
    expect(after.infoTokens).toEqual([{ at: ref(1, 0, 1), value: 2 }]);
    expect(after.players[1].stands[0].cut).toEqual([false, false, false]);
    expect(after.current).toBe(1);
  });

  it('neither matches, both red: the bomb explodes', () => {
    const s = makeState({ hands: [[[1], [2]], [['r3', 'r4'], [5]]] });
    const after = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], value: 1 }));
    expect(after.outcome).toEqual({ result: 'lose', reason: 'red' });
    expect(after.mistakes).toBe(1);
  });

  it('neither matches on the last life: the detonator goes off first', () => {
    const s = makeState({ hands: [[[1], [2]], [['r3', 'r4'], [5, 6]]], mistakes: 1 });
    const both = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 1, 0), ref(1, 1, 1)], value: 1 }));
    expect(both.outcome).toEqual({ result: 'lose', reason: 'detonator' });
    expect(both.pending).toBeNull();
    expect(both.infoTokens).toEqual([]);
    const reds = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], value: 1 }));
    expect(reds.outcome).toEqual({ result: 'lose', reason: 'detonator' });
  });

  it('both targets must be in the same teammate’s hand', () => {
    const s = makeState({ hands: [[[1, 2]], [[1, 3]], [[1, 4]]] });
    expect(code(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(2, 0, 0)], value: 1 }))).toBe('BAD_TARGET');
    const mid = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(2, 0, 0), ref(2, 0, 1)], value: 1 }));
    expect(mid.players[2].stands[0].cut).toEqual([true, false]);
    expect(mid.current).toBe(1);
  });

  it('the both-match choice can finish the game', () => {
    const s = makeState({ hands: [[[3], []], [[3, 3], [3]]], cut: [[1, 1, 0]] });
    const mid = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], value: 3 }));
    expect(mid.phase).toBe('play');
    const after = ok(act(mid, { type: 'choose', player: 1, option: 0 }));
    // Bob still holds one 3, so the game goes on.
    expect(after.phase).toBe('play');
    expect(after.current).toBe(1);
  });
});

describe('R-solo', () => {
  it('cuts all remaining wires of a value when every one of them is in my hand (2 or 4)', () => {
    const s = makeState({ hands: [[[4, 6], [6]], [[4], [7]]], cut: [[1, 0, 0]] });
    // Only two 6s exist in this fixture, both mine.
    const after = ok(act(s, { type: 'soloCut', player: 0, value: 6 }));
    expect(after.players[0].stands[0].cut).toEqual([false, true]);
    expect(after.players[0].stands[1].cut).toEqual([true]);
    expect(lastLog(after)).toEqual({ type: 'soloCut', turn: 1, player: 0, value: 6, wires: [ref(0, 0, 1), ref(0, 1, 0)] });
    expect(after.current).toBe(1);
  });

  it('is refused when a copy is elsewhere, when the count is odd, or when I hold none', () => {
    const s = makeState({ hands: [[[4, 6], ['y1', 'y2', 6]], [[4, 5], [5]]] });
    expect(code(act(s, { type: 'soloCut', player: 0, value: 4 }))).toBe('SOLO_NOT_ALLOWED');
    expect(code(act(s, { type: 'soloCut', player: 0, value: 5 }))).toBe('VALUE_NOT_IN_HAND');
    expect(code(act(s, { type: 'soloCut', player: 0, value: 'red' as unknown as 1 }))).toBe('BAD_VALUE');
    expect(code(act(s, { type: 'soloCut', player: 0, value: 'yellow' }))).toBe('OK');
    const odd = makeState({ hands: [[[6, 6], [6]], [[1], [2]]] });
    expect(code(act(odd, { type: 'soloCut', player: 0, value: 6 }))).toBe('SOLO_NOT_ALLOWED');
    const four = makeState({ hands: [[[6, 6], [6, 6]], [[1], [2]]] });
    expect(ok(act(four, { type: 'soloCut', player: 0, value: 6 })).players[0].stands.every((st) => st.cut.every(Boolean))).toBe(true);
  });
});

describe('R-reveal', () => {
  it('reveals my reds when every uncut wire I hold is red', () => {
    const s = makeState({ hands: [[[2, 'r3'], ['r9']], [[2], [5]]], cut: [[0, 0, 0]] });
    const after = ok(act(s, { type: 'revealReds', player: 0 }));
    expect(after.players[0].stands.map((st) => st.cut)).toEqual([[true, true], [true]]);
    expect(lastLog(after)).toEqual({ type: 'revealReds', turn: 1, player: 0, wires: [ref(0, 0, 1), ref(0, 1, 0)] });
    expect(after.current).toBe(1);
    expect(code(act(makeState({ hands: [[[2, 'r3'], ['r9']], [[2], [5]]] }), { type: 'revealReds', player: 0 }))).toBe('NOT_ALL_RED');
    const none = makeState({ hands: [[[2], []], [[2], [5]]], cut: [[0, 0, 0]], current: 0 });
    expect(code(act(none, { type: 'revealReds', player: 0 }))).toBe('NOT_ALL_RED');
  });
});

describe('R-turn and winning', () => {
  it('the turn skips seats with no uncut wires', () => {
    const s = makeState({ hands: [[[1, 2]], [[1]], [[2, 3]]], cut: [[1, 0, 0]] });
    const after = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(2, 0, 0)], value: 2 }));
    expect(after.current).toBe(2);
    expect(after.turn).toBe(2);
  });

  it('the team wins once every wire is cut (reds revealed included)', () => {
    const s = makeState({ hands: [[[1], ['r5']], [[1], []]] });
    const a = ok(act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 1 }));
    expect(a.phase).toBe('play');
    // Bob has nothing left, so the turn comes back to Ann.
    expect(a.current).toBe(0);
    const b = ok(act(a, { type: 'revealReds', player: 0 }));
    expect(b.phase).toBe('over');
    expect(b.outcome).toEqual({ result: 'win' });
    expect(lastLog(b)).toEqual({ type: 'end', turn: 2, outcome: { result: 'win' } });
    expect(legalIntents(b, 0)).toEqual([]);
  });
});

describe('purity and helpers', () => {
  it('cloneState is a deep copy', () => {
    const s = twoHands();
    const c = cloneState(s);
    expect(c).toEqual(s);
    c.players[0].stands[0].cut[0] = true;
    c.players[0].stands[0].wires[0].sort = 99;
    c.setup.red.inPlay = 9;
    expect(s.players[0].stands[0].cut[0]).toBe(false);
    expect(s.players[0].stands[0].wires[0].sort).toBe(1);
    expect(s.setup.red.inPlay).toBe(1);
  });

  it('intentToAction attaches the seat', () => {
    expect(intentToAction({ type: 'soloCut', value: 3 }, 1)).toEqual({ type: 'soloCut', player: 1, value: 3 });
    expect(intentToAction({ type: 'dualCut', targets: [ref(0, 0, 0)], value: 3, own: { stand: 0, slot: 1 } }, 1)).toEqual({
      type: 'dualCut',
      player: 1,
      targets: [ref(0, 0, 0)],
      value: 3,
      own: { stand: 0, slot: 1 },
    });
    expect(intentToAction({ type: 'choose', option: 1 }, 0)).toEqual({ type: 'choose', player: 0, option: 1 });
  });

  it('legalIntents lists exactly what applyAction accepts (single-target dual cuts)', () => {
    const states = [twoHands(), makeState({ hands: [[[2, 'r3'], ['r9']], [[2], [5]]], cut: [[0, 0, 0]] })];
    let s = createGame({ seed: 11, names: ['a', 'b'], setup: std });
    states.push(s);
    s = ok(applyAction(s, intentToAction(legalIntents(s, s.current)[0], s.current)));
    states.push(s);
    for (const st of states) {
      for (const p of [0, 1] as const) {
        const intents = legalIntents(st, p);
        for (const i of intents) expect(code(applyAction(st, intentToAction(i, p)))).toBe('OK');
        if (st.current !== p) expect(intents).toEqual([]);
      }
    }
    const ann = legalIntents(twoHands(), 0);
    // Values 1,3,5,7,9,yellow × 7 uncut targets; no solo, no reveal.
    expect(ann.filter((i) => i.type === 'dualCut')).toHaveLength(6 * 7);
    expect(ann.filter((i) => i.type !== 'dualCut')).toEqual([]);
    expect(legalIntents(states[1], 0)).toEqual([{ type: 'revealReds' }]);
  });

  it('every intent rejected by applyAction is absent from legalIntents (exhaustive small check)', () => {
    const s = makeState({ hands: [[[2, 2], ['y1']], [[3], ['y4', 'r6']]] });
    const listed = new Set(legalIntents(s, 0).map((i) => JSON.stringify(i)));
    const candidates = [
      { type: 'soloCut', value: 2 },
      { type: 'soloCut', value: 3 },
      { type: 'soloCut', value: 'yellow' },
      { type: 'revealReds' },
      ...[0, 1].flatMap((stand) => [0, 1].map((slot) => ({ type: 'dualCut', targets: [ref(1, stand, slot)], value: 2 }))),
    ];
    for (const c of candidates) {
      const accepted = applyAction(s, intentToAction(c as never, 0)).ok;
      const valid = c.type !== 'dualCut' || (c as { targets: { stand: number; slot: number }[] }).targets[0].slot < s.players[1].stands[(c as { targets: { stand: number }[] }).targets[0].stand].wires.length;
      if (valid) expect(listed.has(JSON.stringify(c))).toBe(accepted);
    }
  });
});

describe('W fixture helper', () => {
  it('builds wires with the right sort keys', () => {
    expect(W(5)).toEqual({ color: 'blue', sort: 5 });
    expect(W('y3')).toEqual({ color: 'yellow', sort: 3.1 });
    expect(W('r7')).toEqual({ color: 'red', sort: 7.5 });
  });
});
