import { describe, it, expect } from 'vitest';
import { legalIntents } from '../../src/engine/game';
import type { PlayerId } from '../../src/engine/types';
import {
  act,
  buildState,
  dual,
  expectError,
  finishSetup,
  isCut,
  newGame,
  ref,
  reveal,
  seats,
  setupInfo,
  solo,
  wireAt,
} from './helpers';

/** 2p setup table, captain 0. P0: [2 y3 5][r6 8]  P1: [1 4][y7 9]. */
const twoP = (captain: PlayerId = 0) =>
  buildState({
    phase: 'setup',
    captain,
    stands: [
      [['2', 'y3', '5'], ['r6', '8']],
      [['1', '4'], ['y7', '9']],
    ],
  });

describe('R-setup-info opening info tokens', () => {
  it('R-setup-info the captain points a token at an own blue wire; it shows the true number', () => {
    const s = act(twoP(), setupInfo(0, 0, 2));
    expect(s.infoTokens).toEqual([{ at: ref(0, 0, 2), value: 5 }]);
    expect(s.phase).toBe('setup');
    expect(s.current).toBe(1);
    expect(isCut(s, ref(0, 0, 2))).toBe(false);
  });

  it('R-setup-info a wire on the second stand may be chosen', () => {
    const s = act(twoP(), setupInfo(0, 1, 1));
    expect(s.infoTokens).toEqual([{ at: ref(0, 1, 1), value: 8 }]);
  });

  it('R-setup-info yellow and red wires cannot be chosen (NOT_BLUE)', () => {
    expectError(twoP(), setupInfo(0, 0, 1), 'NOT_BLUE');
    expectError(twoP(), setupInfo(0, 1, 0), 'NOT_BLUE');
  });

  it('R-setup-info a reference outside the own hand is BAD_REF', () => {
    expectError(twoP(), setupInfo(0, 2, 0), 'BAD_REF');
    expectError(twoP(), setupInfo(0, 0, 3), 'BAD_REF');
    expectError(twoP(), setupInfo(0, 0, -1), 'BAD_REF');
  });

  it('R-setup-info one token per hand, not per stand: after placing, the captain must wait', () => {
    const s = act(twoP(), setupInfo(0, 0, 0));
    expectError(s, setupInfo(0, 1, 1), 'NOT_YOUR_TURN');
  });

  it('R-setup-info captain first: the other seat cannot place before the captain', () => {
    expectError(twoP(0), setupInfo(1, 0, 0), 'NOT_YOUR_TURN');
    expectError(twoP(1), setupInfo(0, 0, 0), 'NOT_YOUR_TURN');
  });

  it('R-setup-info after the last token play starts with the captain on turn 1', () => {
    for (const c of [0, 1] as PlayerId[]) {
      let s = twoP(c);
      const other = (1 - c) as PlayerId;
      s = act(s, setupInfo(c, 0, 0));
      expect(s.current).toBe(other);
      s = act(s, setupInfo(other, 0, 0));
      expect(s.phase).toBe('play');
      expect(s.current).toBe(c);
      expect(s.turn).toBe(1);
      expect(s.infoTokens.length).toBe(2);
      expect(s.mistakes).toBe(0);
    }
  });

  it('R-setup-info 3 players go clockwise from the captain (1, 2, 0), then the captain plays', () => {
    let s = buildState({
      phase: 'setup',
      captain: 1,
      stands: [[['3', '6']], [['1', '2'], ['7', '9']], [['4', '5']]],
    });
    s = act(s, setupInfo(1, 1, 0));
    expect(s.current).toBe(2);
    s = act(s, setupInfo(2, 0, 1));
    expect(s.current).toBe(0);
    s = act(s, setupInfo(0, 0, 0));
    expect(s.phase).toBe('play');
    expect(s.current).toBe(1);
    expect(s.turn).toBe(1);
    expect(s.infoTokens).toEqual([
      { at: ref(1, 1, 0), value: 7 },
      { at: ref(2, 0, 1), value: 5 },
      { at: ref(0, 0, 0), value: 3 },
    ]);
  });

  it('R-setup-info a seat with no blue wire is skipped (3p)', () => {
    let s = buildState({
      phase: 'setup',
      captain: 0,
      stands: [[['3', '6'], ['8']], [['1', '2']], [['y4', 'r9']]],
    });
    s = act(s, setupInfo(0, 0, 0));
    s = act(s, setupInfo(1, 0, 0));
    expect(s.phase).toBe('play');
    expect(s.current).toBe(0);
  });

  it('R-setup-info a seat with no blue wire is skipped (2p: play starts right after the captain)', () => {
    let s = buildState({
      phase: 'setup',
      captain: 0,
      stands: [[['3'], ['6']], [['y4'], ['r9']]],
    });
    s = act(s, setupInfo(0, 1, 0));
    expect(s.phase).toBe('play');
    expect(s.current).toBe(0);
    expect(s.turn).toBe(1);
  });

  it('R-setup-info turn actions are refused during setup (WRONG_PHASE)', () => {
    const s = twoP();
    expectError(s, dual(0, [ref(1, 0, 0)], 2), 'WRONG_PHASE');
    expectError(s, solo(0, 2), 'WRONG_PHASE');
    expectError(s, reveal(0), 'WRONG_PHASE');
  });

  it('R-setup-info setupInfo is refused once play has started (WRONG_PHASE)', () => {
    const s = buildState({ stands: [[['2'], ['5']], [['1'], ['4']]] });
    expectError(s, setupInfo(0, 0, 0), 'WRONG_PHASE');
  });

  it('R-setup-info legalIntents in setup: exactly one setupInfo per own uncut blue wire, nothing for others', () => {
    const s = twoP();
    const mine = legalIntents(s, 0);
    expect(mine.every((i) => i.type === 'setupInfo')).toBe(true);
    const wires = mine.map((i) => (i.type === 'setupInfo' ? `${i.wire.stand}:${i.wire.slot}` : '')).sort();
    expect(wires).toEqual(['0:0', '0:2', '1:1']);
    expect(legalIntents(s, 1)).toEqual([]);
  });

  it('R-setup-info real games: each seat places one token on a blue wire, captain first, then play', () => {
    for (const n of [2, 3, 4, 5]) {
      for (let seed = 1; seed <= 5; seed++) {
        const start = newGame({ seed, players: n, preset: 'hard', captain: (seed % n) as PlayerId });
        const s = finishSetup(start);
        expect(s.phase).toBe('play');
        expect(s.current).toBe(start.captain);
        expect(s.turn).toBe(1);
        expect(s.infoTokens.length).toBe(n);
        const owners = s.infoTokens.map((t) => t.at.player);
        expect(owners).toEqual(seats(n).map((i) => ((start.captain + i) % n) as PlayerId));
        for (const t of s.infoTokens) {
          const w = wireAt(s, t.at);
          expect(w.color).toBe('blue');
          expect(t.value).toBe(w.sort);
        }
      }
    }
  });
});
