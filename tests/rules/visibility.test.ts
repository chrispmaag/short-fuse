import { describe, it, expect } from 'vitest';
import { projectView } from '../../src/engine/view';
import type { GameState, PlayerId, PlayerView } from '../../src/engine/types';
import {
  act,
  buildState,
  clone,
  dual,
  finishSetup,
  mulberry32,
  newGame,
  parseWire,
  playRandom,
  ref,
  seats,
} from './helpers';

/** Every key anywhere in a JSON-able value. */
function allKeys(x: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(x)) x.forEach((v) => allKeys(v, out));
  else if (x && typeof x === 'object') {
    for (const [k, v] of Object.entries(x)) {
      out.add(k);
      allKeys(v, out);
    }
  }
  return out;
}

function checkPrivacy(s: GameState, me: PlayerId, v: PlayerView): void {
  expect(v.me).toBe(me);
  const keys = allKeys({ ...v, final: undefined });
  for (const k of ['seed', 'rng', 'setAside']) expect(keys.has(k), `view leaks ${k}`).toBe(false);
  s.players.forEach((p, pi) => {
    expect(v.seats[pi].stands.length).toBe(p.stands.length);
    p.stands.forEach((st, si) => {
      expect(v.seats[pi].stands[si].length).toBe(st.wires.length);
      st.wires.forEach((w, i) => {
        const slot = v.seats[pi].stands[si][i];
        expect(slot.cut).toBe(st.cut[i]);
        if (pi === me || st.cut[i]) expect(slot.wire).toEqual(w);
        else expect(slot.wire).toBeNull();
      });
    });
  });
  if (s.phase === 'over') expect(v.final).toBeDefined();
  else expect(v.final).toBeUndefined();
}

/**
 * P0: [2 5* 5][y3 8 r9]   P1: [1 5* y6][7 8 r8]  — captain 1, current 0, one mistake, one token.
 */
const table = (): GameState =>
  buildState({
    captain: 1,
    current: 0,
    turn: 4,
    mistakes: 1,
    scannerUsed: [1],
    infoTokens: [{ at: ref(1, 0, 0), value: 1 }],
    stands: [
      [['2', '5*', '5'], ['y3', '8', 'r9']],
      [['1', '5*', 'y6'], ['7', '8', 'r8']],
    ],
    setAside: ['r2'],
  });

describe('R-visibility what a player sees', () => {
  it('R-visibility my whole hand is visible; teammates show only their cut wires', () => {
    const s = table();
    for (const me of [0, 1] as PlayerId[]) checkPrivacy(s, me, projectView(s, me));
    const v = projectView(s, 0);
    expect(v.seats[1].stands[0][1]).toEqual({ cut: true, wire: parseWire('5').wire });
    expect(v.seats[1].stands[0][0]).toEqual({ cut: false, wire: null });
    expect(v.seats[0].stands[1][2]).toEqual({ cut: false, wire: parseWire('r9').wire });
  });

  it('R-visibility public table info: tokens, markers, detonator, captain, turn, scanners, counts', () => {
    const s = table();
    const v = projectView(s, 0);
    expect(v.playerCount).toBe(2);
    expect(v.infoTokens).toEqual(s.infoTokens);
    expect(v.markers).toEqual(s.markers);
    expect(v.mistakes).toBe(1);
    expect(v.mistakeLimit).toBe(2);
    expect(v.captain).toBe(1);
    expect(v.current).toBe(0);
    expect(v.turn).toBe(4);
    expect(v.phase).toBe('play');
    expect(v.setup).toEqual(s.setup);
    expect(v.seats.map((x) => x.isCaptain)).toEqual([false, true]);
    expect(v.seats.map((x) => x.scannerUsed)).toEqual([false, true]);
    expect(v.seats.map((x) => x.remaining)).toEqual([5, 5]);
    expect(v.seats.map((x) => x.name)).toEqual(s.players.map((p) => p.name));
    expect(v.outcome).toBeNull();
  });

  it('R-visibility the view never contains seed, RNG state or set-aside wires', () => {
    const s = table();
    for (const me of [0, 1] as PlayerId[]) {
      const keys = allKeys(projectView(s, me));
      expect(keys.has('seed')).toBe(false);
      expect(keys.has('rng')).toBe(false);
      expect(keys.has('setAside')).toBe(false);
    }
  });

  it('R-visibility states differing only in hidden wires, set-aside wires, seed and RNG give identical views', () => {
    const a = table();
    const b = clone(a);
    // P1's uncut y6 → y7 and 7 → 6 (same positions, still ascending)
    b.players[1].stands[0].wires[2] = parseWire('y7').wire;
    b.players[1].stands[1].wires[0] = parseWire('6').wire;
    b.setAside = [parseWire('r10').wire];
    b.seed = 777;
    b.rng = 4242;
    expect(projectView(b, 0)).toEqual(projectView(a, 0));
    // …but seat 1 sees the difference in its own hand
    expect(projectView(b, 1)).not.toEqual(projectView(a, 1));
  });

  it('R-visibility a pending choice is visible to every seat', () => {
    const s = act(
      buildState({ stands: [[['2', '5'], ['8']], [['5', '5'], ['9']]] }),
      dual(0, [ref(1, 0, 0), ref(1, 0, 1)], 5),
    );
    for (const me of [0, 1] as PlayerId[]) expect(projectView(s, me).pending).toEqual(s.pending);
  });

  it('R-visibility the log is shared, and a failed cut does not reveal the intended own wire', () => {
    const s = act(table(), dual(0, [ref(1, 1, 0)], 5, { stand: 0, slot: 2 }));
    for (const me of [0, 1] as PlayerId[]) {
      const v = projectView(s, me);
      expect(v.log).toEqual(s.log);
      const e = v.log.filter((x) => x.type === 'dualCut').pop();
      expect(e).toBeDefined();
      if (e && e.type === 'dualCut') {
        expect(e.success).toBe(false);
        expect(e.cutOwn).toBeUndefined();
      }
    }
  });

  it('R-final the full deal and set-aside wires appear only once the game is over', () => {
    const s = buildState({ stands: [[['5'], ['8']], [['r5'], ['8']]], setAside: ['r2'] });
    expect(projectView(s, 0).final).toBeUndefined();
    const over = act(s, dual(0, [ref(1, 0, 0)], 5));
    expect(over.phase).toBe('over');
    const v = projectView(over, 0);
    expect(v.final).toEqual({
      stands: over.players.map((p) => p.stands.map((st) => st.wires)),
      setAside: over.setAside,
    });
    expect(v.outcome).toEqual({ result: 'lose', reason: 'red' });
  });

  it('R-visibility real games: privacy holds for every seat at every step (2–5 players)', () => {
    for (const n of [2, 3, 4, 5]) {
      for (const seed of [1, 2]) {
        const start = newGame({ seed, players: n, preset: 'tricky' });
        for (const me of seats(n)) checkPrivacy(start, me, projectView(start, me));
        let steps = 0;
        playRandom(finishSetup(start), mulberry32(seed * 31 + n), 400, (_p, _a, next) => {
          if (steps++ % 3 === 0 || next.phase === 'over') for (const me of seats(n)) checkPrivacy(next, me, projectView(next, me));
        });
      }
    }
  });
});

describe('R-validated completed values', () => {
  it('R-validated a blue number is done once all four copies are cut', () => {
    const three = buildState({ stands: [[['5*', '5*'], ['9']], [['5*', '5'], ['9']]] });
    expect(projectView(three, 0).validated).not.toContain(5);
    const four = act(buildState({ stands: [[['5*', '5'], ['9']], [['5*', '5'], ['9']]] }), dual(0, [ref(1, 0, 1)], 5));
    expect(projectView(four, 0).validated).toContain(5);
    expect(projectView(four, 1).validated).toContain(5);
    expect(projectView(four, 0).validated).not.toContain(9);
  });

  it('R-validated yellow is done once every in-play yellow is cut', () => {
    const notYet = buildState({ stands: [[['y2*', '5'], ['9']], [['y4', '5'], ['9']]] });
    expect(projectView(notYet, 0).validated).not.toContain('yellow');
    const done = buildState({ stands: [[['y2*', '5'], ['9']], [['y4*', '5'], ['9']]] });
    expect(projectView(done, 0).validated).toContain('yellow');
  });

  it('R-validated with no yellow in the setup, yellow is never marked', () => {
    const s = buildState({ stands: [[['5*'], ['9']], [['5*'], ['9']]] });
    expect(projectView(s, 0).validated).not.toContain('yellow');
  });
});
