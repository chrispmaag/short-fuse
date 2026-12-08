import { describe, it, expect } from 'vitest';
import { applyAction, legalIntents } from '../../src/engine/game';
import type { Action, GameState } from '../../src/engine/types';
import { act, buildState, choose, cutThen, dual, expectError, ref, reveal, setupInfo, solo } from './helpers';

function expectWin(s: GameState): void {
  expect(s.phase).toBe('over');
  expect(s.outcome).toEqual({ result: 'win' });
  expect(s.log[s.log.length - 1]).toMatchObject({ type: 'end', outcome: { result: 'win' } });
}

describe('R-turn turn order', () => {
  it('R-turn 2 players alternate and the turn counter goes up by one each time', () => {
    let s = buildState({ stands: [[['2', '5', '5'], ['8']], [['5', '5', '7'], ['8']]] });
    s = cutThen(s, dual(0, [ref(1, 0, 0)], 5));
    expect([s.current, s.turn]).toEqual([1, 2]);
    s = act(s, dual(1, [ref(0, 0, 0)], 7)); // wrong, survivable
    expect([s.current, s.turn]).toEqual([0, 3]);
  });

  it('R-turn 3 players go clockwise from the captain', () => {
    let s = buildState({
      captain: 1,
      stands: [[['1', '2', '3']], [['1', '2', '3'], ['4']], [['1', '2', '3']]],
    });
    s = act(s, dual(1, [ref(2, 0, 0)], 1));
    expect(s.current).toBe(2);
    s = act(s, dual(2, [ref(0, 0, 1)], 2));
    expect(s.current).toBe(0);
    s = act(s, dual(0, [ref(1, 0, 2)], 3));
    expect(s.current).toBe(1);
    expect(s.turn).toBe(4);
  });

  it('R-turn a seat with an empty hand is skipped (3p)', () => {
    let s = buildState({
      stands: [[['1', '2'], ['4']], [['3*', '3*']], [['1', '2', '4']]],
    });
    s = act(s, dual(0, [ref(2, 0, 0)], 1));
    expect(s.current).toBe(2);
    expect(s.turn).toBe(2);
  });

  it('R-turn a hand emptied by the cut is skipped right away (2p: the actor goes again)', () => {
    let s = buildState({ stands: [[['5', '7', '7'], ['9']], [['5'], ['9']]] });
    s = act(s, dual(0, [ref(1, 1, 0)], 9));
    expect(s.current).toBe(1);
    s = act(s, dual(1, [ref(0, 0, 0)], 5));
    // P1 is now empty; P0 still holds 7, 7
    expect(s.phase).toBe('play');
    expect(s.current).toBe(0);
    expect(s.turn).toBe(3);
    s = act(s, solo(0, 7));
    expectWin(s);
  });

  it('R-turn when every teammate is empty, the same player keeps the turn', () => {
    let s = buildState({ stands: [[['5', '5', '7'], ['7']], [['1*'], ['2*']]] });
    s = act(s, solo(0, 5));
    expect(s.current).toBe(0);
    expect(s.turn).toBe(2);
  });

  it('R-turn after a pending choice resolves, the turn passes from the actor, not the chooser', () => {
    let s = buildState({
      stands: [[['1', '5'], ['8']], [['1', '9']], [['5', '5', '9']]],
    });
    s = act(s, dual(0, [ref(2, 0, 0), ref(2, 0, 1)], 5));
    s = act(s, choose(2, 0));
    expect(s.current).toBe(1);
    expect(s.turn).toBe(2);
  });

  it('R-turn a red-only hand still gets turns (it must reveal)', () => {
    let s = buildState({ stands: [[['5', '6'], ['5']], [['5'], ['r6']]] });
    s = cutThen(s, dual(0, [ref(1, 0, 0)], 5));
    expect(s.current).toBe(1);
    expect(legalIntents(s, 1)).toEqual([{ type: 'revealReds' }]);
  });
});

describe('R-end winning and game over', () => {
  it('R-end win by a dual cut that cuts the last two wires', () => {
    expectWin(act(buildState({ stands: [[['5'], ['5*']], [['5'], ['5*']]] }), dual(0, [ref(1, 0, 0)], 5)));
  });

  it('R-end win by a solo cut', () => {
    expectWin(act(buildState({ stands: [[['5', '5'], ['5', '5']], [['1*'], ['1*']]] }), solo(0, 5)));
  });

  it('R-end win by revealing the last reds', () => {
    expectWin(act(buildState({ stands: [[['2*', 'r4'], ['r9']], [['2*'], ['8*']]] }), reveal(0)));
  });

  it('R-end after a scanner choice the unchosen matching wire stays uncut, so play goes on', () => {
    let s = buildState({ stands: [[['5'], ['5*']], [['5', '5'], ['5*']]] });
    s = act(s, dual(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    s = act(s, choose(1, 0));
    expect(s.phase).toBe('play');
    expect(s.outcome).toBeNull();
    expect(s.current).toBe(1);
  });

  it('R-end uncut red wires block the win until revealed', () => {
    let s = buildState({ stands: [[['5'], ['5*']], [['5'], ['r9']]] });
    s = act(s, dual(0, [ref(1, 0, 0)], 5));
    expect(s.phase).toBe('play');
    expect(s.current).toBe(1);
    s = act(s, reveal(1));
    expectWin(s);
  });

  it('R-end every action after the game ends is GAME_OVER, from every seat, before any other check', () => {
    const over = act(buildState({ stands: [[['5'], ['5*']], [['5'], ['5*']]] }), dual(0, [ref(1, 0, 0)], 5));
    const actions: Action[] = [
      dual(0, [ref(1, 0, 0)], 5),
      dual(1, [ref(0, 0, 0)], 5),
      solo(0, 5),
      reveal(1),
      choose(1, 0),
      setupInfo(0, 0, 0),
      dual(4, [ref(1, 0, 0)], 5),
    ];
    for (const a of actions) expectError(over, a, 'GAME_OVER');
    expect(legalIntents(over, 0)).toEqual([]);
    expect(legalIntents(over, 1)).toEqual([]);
  });

  it('R-end a loss is also final (GAME_OVER after an explosion)', () => {
    const over = act(buildState({ stands: [[['5'], ['8']], [['r5'], ['8']]] }), dual(0, [ref(1, 0, 0)], 5));
    expect(over.outcome).toEqual({ result: 'lose', reason: 'red' });
    expectError(over, dual(0, [ref(1, 1, 0)], 8), 'GAME_OVER');
  });

  it('R-errors every refused action leaves the result shape {ok:false, code, error}', () => {
    const r = applyAction(buildState({ stands: [[['5'], ['8']], [['5'], ['8']]] }), solo(1, 5));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r).sort()).toEqual(['code', 'error', 'ok']);
  });
});
