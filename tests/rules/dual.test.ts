import { describe, it, expect } from 'vitest';
import { legalIntents } from '../../src/engine/game';
import type { GameState, LogEntry, PlayerId } from '../../src/engine/types';
import { standsFor } from '../../src/engine/types';
import { act, buildState, cutCount, dual, expectError, isCut, ref } from './helpers';

/**
 * 2p table, captain 0 to act.
 *   P0: s0 [2 5 5]   s1 [y3 8 r9]
 *   P1: s0 [1 5 y6]  s1 [7 8 r8]
 */
const table = (over: Partial<Parameters<typeof buildState>[0]> = {}): GameState =>
  buildState({
    stands: [
      [['2', '5', '5'], ['y3', '8', 'r9']],
      [['1', '5', 'y6'], ['7', '8', 'r8']],
    ],
    ...over,
  });

function lastOf<T extends LogEntry['type']>(s: GameState, type: T): Extract<LogEntry, { type: T }> {
  const e = [...s.log].reverse().find((x) => x.type === type);
  if (!e) throw new Error(`no ${type} log entry`);
  return e as Extract<LogEntry, { type: T }>;
}

/** N seats, captain 0, stands per standsFor. Seat 0 holds 5 and 6; others hold 1 and 9 (+2 on a second stand). */
function tableN(n: number, mistakes: number): GameState {
  const stands = Array.from({ length: n }, (_, i) => {
    const two = standsFor(n, i === 0) === 2;
    if (i === 0) return two ? [['5'], ['6']] : [['5', '6']];
    return two ? [['1', '9'], ['2']] : [['1', '9']];
  });
  return buildState({ stands, mistakes });
}

describe('R-dual matching cut', () => {
  it('R-dual right guess: the target and the actor\'s leftmost matching wire are cut', () => {
    const s = act(table(), dual(0, [ref(1, 0, 1)], 5));
    expect(isCut(s, ref(1, 0, 1))).toBe(true);
    expect(isCut(s, ref(0, 0, 1))).toBe(true);
    expect(isCut(s, ref(0, 0, 2))).toBe(false);
    expect(cutCount(s)).toBe(2);
    expect(s.mistakes).toBe(0);
    expect(s.infoTokens).toEqual([]);
    expect(s.phase).toBe('play');
  });

  it('R-dual positions never move: wires and order are unchanged by a cut', () => {
    const before = table();
    const s = act(before, dual(0, [ref(1, 0, 1)], 5));
    expect(s.players.map((p) => p.stands.map((st) => st.wires))).toEqual(before.players.map((p) => p.stands.map((st) => st.wires)));
  });

  it('R-dual `own` picks which of the actor\'s matching wires is cut', () => {
    const s = act(table(), dual(0, [ref(1, 0, 1)], 5, { stand: 0, slot: 2 }));
    expect(isCut(s, ref(0, 0, 2))).toBe(true);
    expect(isCut(s, ref(0, 0, 1))).toBe(false);
  });

  it('R-dual the actor\'s matching wire may be on their second stand', () => {
    const s = act(table(), dual(0, [ref(1, 1, 1)], 8));
    expect(isCut(s, ref(1, 1, 1))).toBe(true);
    expect(isCut(s, ref(0, 1, 1))).toBe(true);
  });

  it('R-dual default own wire is the leftmost uncut match, first stand first', () => {
    const s0 = buildState({
      stands: [
        [['2', '5*', '6'], ['5', '9']],
        [['5', '7'], ['8']],
      ],
    });
    const s = act(s0, dual(0, [ref(1, 0, 0)], 5));
    expect(isCut(s, ref(0, 1, 0))).toBe(true);
  });

  it('R-yellow naming yellow matches any yellow wire (different kinds)', () => {
    const s = act(table(), dual(0, [ref(1, 0, 2)], 'yellow'));
    expect(isCut(s, ref(1, 0, 2))).toBe(true);
    expect(isCut(s, ref(0, 1, 0))).toBe(true);
    expect(s.mistakes).toBe(0);
  });

  it('R-dual success is logged with the target and the own wire cut', () => {
    const s = act(table(), dual(0, [ref(1, 0, 1)], 5));
    const e = lastOf(s, 'dualCut');
    expect(e.player).toBe(0);
    expect(e.success).toBe(true);
    expect(e.value).toBe(5);
    expect(e.targets).toEqual([ref(1, 0, 1)]);
    expect(e.cutTarget).toEqual(ref(1, 0, 1));
    expect(e.cutOwn).toEqual(ref(0, 0, 1));
    expect(e.mistakes).toBe(0);
  });
});

describe('R-dual wrong guess', () => {
  it('R-dual wrong on blue: one mistake, an info token with the true value, nothing cut', () => {
    const s = act(table(), dual(0, [ref(1, 0, 0)], 5));
    expect(s.mistakes).toBe(1);
    expect(s.infoTokens).toEqual([{ at: ref(1, 0, 0), value: 1 }]);
    expect(cutCount(s)).toBe(0);
    expect(s.phase).toBe('play');
    expect(s.outcome).toBeNull();
  });

  it('R-dual wrong guess is logged with the token and does not reveal the intended own wire', () => {
    const s = act(table(), dual(0, [ref(1, 0, 0)], 5, { stand: 0, slot: 2 }));
    const e = lastOf(s, 'dualCut');
    expect(e.success).toBe(false);
    expect(e.info).toEqual({ at: ref(1, 0, 0), value: 1 });
    expect(e.mistakes).toBe(1);
    expect(e.cutOwn).toBeUndefined();
    expect(e.red).toBeFalsy();
  });

  it('R-yellow wrong guess on a yellow wire places a yellow info token', () => {
    const s = act(table(), dual(0, [ref(1, 0, 2)], 5));
    expect(s.infoTokens).toEqual([{ at: ref(1, 0, 2), value: 'yellow' }]);
    expect(s.mistakes).toBe(1);
  });

  it('R-yellow naming yellow on a blue wire places that wire\'s number', () => {
    const s = act(table(), dual(0, [ref(1, 1, 0)], 'yellow'));
    expect(s.infoTokens).toEqual([{ at: ref(1, 1, 0), value: 7 }]);
    expect(s.mistakes).toBe(1);
  });

  it('R-dual wrong on red: the bomb explodes (lose, reason red), no info token', () => {
    const s = act(table(), dual(0, [ref(1, 1, 2)], 8));
    expect(s.phase).toBe('over');
    expect(s.outcome).toEqual({ result: 'lose', reason: 'red' });
    expect(s.infoTokens).toEqual([]);
    expect(s.log[s.log.length - 1]).toMatchObject({ type: 'end', outcome: { result: 'lose', reason: 'red' } });
  });

  it('R-detonator 2 players: the first mistake is survived, the second loses', () => {
    let s = act(table(), dual(0, [ref(1, 0, 0)], 5));
    expect(s.phase).toBe('play');
    expect(s.mistakes).toBe(1);
    expect(s.current).toBe(1);
    // P1 names 1 at P0's "2"
    s = act(s, dual(1, [ref(0, 0, 0)], 1));
    expect(s.phase).toBe('over');
    expect(s.outcome).toEqual({ result: 'lose', reason: 'detonator' });
    expect(s.mistakes).toBe(2);
    expect(s.log[s.log.length - 1]).toMatchObject({ type: 'end', outcome: { result: 'lose', reason: 'detonator' } });
  });

  for (const n of [2, 3, 4, 5]) {
    it(`R-detonator [N=${n}] the team survives ${n - 1} mistakes; mistake ${n} loses`, () => {
      const survive = act(tableN(n, n - 2), dual(0, [ref(1, 0, 0)], 5));
      expect(survive.phase).toBe('play');
      expect(survive.mistakes).toBe(n - 1);
      const lose = act(tableN(n, n - 1), dual(0, [ref(1, 0, 0)], 5));
      expect(lose.phase).toBe('over');
      expect(lose.outcome).toEqual({ result: 'lose', reason: 'detonator' });
    });
  }

  it('R-detonator a right guess never moves the detonator, even at limit − 1', () => {
    const s = act(table({ mistakes: 1 }), dual(0, [ref(1, 0, 1)], 5));
    expect(s.mistakes).toBe(1);
    expect(s.phase).toBe('play');
  });

  it('R-dual red explodes even with the detonator at 0', () => {
    const s = act(table({ mistakes: 0 }), dual(0, [ref(1, 1, 2)], 'yellow'));
    expect(s.outcome).toEqual({ result: 'lose', reason: 'red' });
  });
});

describe('R-dual legality', () => {
  it('R-dual the actor must hold an uncut wire of the named value (VALUE_NOT_IN_HAND)', () => {
    expectError(table(), dual(0, [ref(1, 0, 0)], 1), 'VALUE_NOT_IN_HAND');
    expectError(table(), dual(0, [ref(1, 1, 0)], 7), 'VALUE_NOT_IN_HAND');
  });

  it('R-dual a cut wire of that value does not count as holding it', () => {
    const s = buildState({ stands: [[['5*', '6'], ['y2*']], [['5', '7'], ['y8']]] });
    expectError(s, dual(0, [ref(1, 0, 0)], 5), 'VALUE_NOT_IN_HAND');
    expectError(s, dual(0, [ref(1, 1, 0)], 'yellow'), 'VALUE_NOT_IN_HAND');
  });

  it('R-dual yellow cannot be named without an uncut yellow in hand', () => {
    const s = buildState({ stands: [[['5', '6'], ['9']], [['5', 'y7'], ['8']]] });
    expectError(s, dual(0, [ref(1, 0, 1)], 'yellow'), 'VALUE_NOT_IN_HAND');
  });

  it('R-dual red can never be named; nor 0, 13, fractions or negatives (BAD_VALUE)', () => {
    const s = table();
    for (const v of ['red', 0, 13, 2.5, -5] as unknown as number[]) {
      expectError(s, dual(0, [ref(1, 0, 0)], v), 'BAD_VALUE');
    }
  });

  it('R-dual values above blueMax are BAD_VALUE', () => {
    const s = buildState({
      stands: [[['1', '2'], ['3']], [['4', '5'], ['6']]],
      setup: { blueMax: 6, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } },
    });
    expectError(s, dual(0, [ref(1, 0, 0)], 7), 'BAD_VALUE');
  });

  it('R-dual the target must be a teammate\'s wire, not your own (BAD_TARGET)', () => {
    expectError(table(), dual(0, [ref(0, 0, 2)], 5), 'BAD_TARGET');
  });

  it('R-dual zero or three targets is BAD_TARGET', () => {
    expectError(table(), dual(0, [], 5), 'BAD_TARGET');
    expectError(table(), dual(0, [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)], 5), 'BAD_TARGET');
  });

  it('R-dual the target must be uncut (ALREADY_CUT)', () => {
    const s = buildState({ stands: [[['2', '5', '5'], ['8']], [['1', '5*', '5'], ['7']]] });
    expectError(s, dual(0, [ref(1, 0, 1)], 5), 'ALREADY_CUT');
  });

  it('R-dual a target off the table is BAD_REF', () => {
    const s = table();
    expectError(s, dual(0, [ref(1, 2, 0)], 5), 'BAD_REF');
    expectError(s, dual(0, [ref(1, 0, 3)], 5), 'BAD_REF');
    expectError(s, dual(0, [ref(1, 0, -1)], 5), 'BAD_REF');
    expectError(s, dual(0, [ref(2, 0, 0)], 5), 'BAD_REF');
  });

  it('R-dual `own` must be an uncut wire of the named value', () => {
    expectError(table(), dual(0, [ref(1, 0, 1)], 5, { stand: 0, slot: 0 }), 'BAD_REF');
    expectError(table(), dual(0, [ref(1, 0, 1)], 5, { stand: 3, slot: 0 }), 'BAD_REF');
    const s = buildState({ stands: [[['2', '5*', '5'], ['8']], [['1', '5'], ['7']]] });
    expectError(s, dual(0, [ref(1, 0, 1)], 5, { stand: 0, slot: 1 }), 'ALREADY_CUT');
  });

  it('R-turn only the current player may dual cut (NOT_YOUR_TURN)', () => {
    expectError(table(), dual(1, [ref(0, 0, 1)], 5), 'NOT_YOUR_TURN');
  });

  it('R-errors an action from a seat not in the game is UNKNOWN_PLAYER', () => {
    expectError(table(), dual(2, [ref(1, 0, 1)], 5), 'UNKNOWN_PLAYER');
    expectError(table(), dual(4, [ref(1, 0, 1)], 5), 'UNKNOWN_PLAYER');
  });

  it('R-legal legalIntents lists one dual cut per (held value, teammate uncut wire) and nothing else here', () => {
    const s = table();
    const intents = legalIntents(s, 0);
    expect(intents.every((i) => i.type === 'dualCut')).toBe(true);
    const got = intents
      .map((i) => (i.type === 'dualCut' ? `${String(i.value)}@${i.targets.map((t) => `${t.player}.${t.stand}.${t.slot}`).join('+')}${i.own ? '!' : ''}` : ''))
      .sort();
    const want: string[] = [];
    for (const v of [2, 5, 8, 'yellow']) {
      for (const [st, n] of [[0, 3], [1, 3]] as const) for (let k = 0; k < n; k++) want.push(`${v}@1.${st}.${k}`);
    }
    expect(got).toEqual(want.sort());
    expect(legalIntents(s, 1 as PlayerId)).toEqual([]);
  });
});
