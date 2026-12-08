import { describe, expect, it } from 'vitest';
import { applyAction, createGame, legalIntents, intentToAction } from '../../src/engine/game';
import { makeRng, pick } from '../../src/engine/rng';
import { projectView, validatedValues } from '../../src/engine/view';
import { PRESETS, type GameState, type PlayerId, type PlayerView } from '../../src/engine/types';
import { makeState, ref } from './fixtures';
import { playAIGame } from './sim';

const tricky = PRESETS.find((p) => p.id === 'tricky')!.setup;

/** Asserts that `v` reveals nothing about other seats' uncut wires or the set-aside wires. */
export function expectPrivate(state: GameState, v: PlayerView): void {
  const json = JSON.stringify(v);
  for (const key of ['"seed"', '"rng"']) expect(json).not.toContain(key);
  if (state.phase !== 'over') {
    expect(v.final).toBeUndefined();
    expect(json).not.toContain('"setAside"');
  }
  state.players.forEach((p, pi) => {
    p.stands.forEach((st, si) => {
      st.wires.forEach((w, i) => {
        const slot = v.seats[pi].stands[si][i];
        expect(slot.cut).toBe(st.cut[i]);
        if (pi === v.me || st.cut[i]) expect(slot.wire).toEqual(w);
        else expect(slot.wire).toBeNull();
      });
    });
  });
}

describe('projectView', () => {
  it('shows my whole hand, only cut wires of others, and no secrets', () => {
    const s = createGame({ seed: 4, names: ['Ann', 'Bob'], setup: tricky });
    for (const p of [0, 1] as PlayerId[]) {
      const v = projectView(s, p);
      expect(v.me).toBe(p);
      expect(v.playerCount).toBe(2);
      expect(v.mistakeLimit).toBe(2);
      expect(v.seats.map((x) => x.isCaptain)).toEqual([s.captain === 0, s.captain === 1]);
      expect(v.seats.map((x) => x.remaining)).toEqual(s.players.map((pl) => pl.stands.reduce((n, st) => n + st.wires.length, 0)));
      expect(v.markers).toEqual(s.markers);
      expect(v.setup).toEqual(s.setup);
      expectPrivate(s, v);
    }
  });

  it('stays private through whole AI games and reveals everything only at the end', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const end = playAIGame(seed, tricky, {
        onStep: ({ after }) => {
          for (const p of [0, 1] as PlayerId[]) expectPrivate(after, projectView(after, p));
        },
      });
      const v = projectView(end, 0);
      expect(v.final).toEqual({
        stands: end.players.map((p) => p.stands.map((st) => st.wires)),
        setAside: end.setAside,
      });
      expect(v.outcome).toEqual(end.outcome);
    }
  });

  it('copies everything (no aliasing of engine state)', () => {
    const s = createGame({ seed: 4, names: ['Ann', 'Bob'], setup: tricky });
    const v = projectView(s, 0);
    v.seats[0].stands[0][0].wire!.sort = 99;
    v.markers[0].sort = 99;
    v.setup.blueMax = 1;
    expect(s.players[0].stands[0].wires[0].sort).not.toBe(99);
    expect(s.markers[0].sort).not.toBe(99);
    expect(s.setup.blueMax).toBe(12);
    expect(() => projectView(s, 3 as PlayerId)).toThrow();
  });

  it('shows pending choices, info tokens and the log to everyone', () => {
    const s = makeState({ hands: [[[1, 9], [9]], [[9, 9], [5]]] });
    const res = applyAction(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], value: 9 });
    if (!res.ok) throw new Error(res.error);
    for (const p of [0, 1] as PlayerId[]) {
      const v = projectView(res.state, p);
      expect(v.pending).toEqual(res.state.pending);
      expect(v.log).toEqual(res.state.log);
      expect(v.seats[0].scannerUsed).toBe(true);
    }
  });
});

describe('R-validated', () => {
  it('lists blue values with all 4 copies cut, and yellow once every in-play yellow is cut', () => {
    const s = makeState({
      hands: [
        [
          ['y1', 2, 2],
          [3, 3],
        ],
        [
          [2, 2, 'y5'],
          [3, 4],
        ],
      ],
      cut: [
        [0, 0, 0],
        [0, 0, 1],
        [1, 0, 0],
        [1, 0, 1],
        [0, 0, 2],
        [0, 1, 0],
        [0, 1, 1],
        [1, 1, 0],
      ],
    });
    expect(validatedValues(s)).toEqual([2]);
    s.players[1].stands[0].cut[2] = true;
    expect(validatedValues(s)).toEqual([2, 'yellow']);
    expect(projectView(s, 1).validated).toEqual([2, 'yellow']);
    // No yellow in play: never validated.
    const noY = makeState({ hands: [[[1], [1]], [[1], [1]]], cut: [[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 0]] });
    expect(validatedValues(noY)).toEqual([1]);
  });
});

describe('R-validated regression: yellow only once every in-play yellow is cut', () => {
  const allYellowCut = (s: GameState): boolean =>
    s.players.every((p) => p.stands.every((st) => st.wires.every((w, i) => w.color !== 'yellow' || st.cut[i])));
  const check = (s: GameState): void => {
    const expected = s.setup.yellow.inPlay > 0 && allYellowCut(s);
    for (const p of s.players) expect(projectView(s, p.id).validated.includes('yellow')).toBe(expected);
  };

  it('holds at every step of AI games on every preset', () => {
    for (const preset of PRESETS) for (let seed = 1; seed <= 25; seed++) playAIGame(seed, preset.setup, { onStep: ({ after }) => check(after) });
  });

  it('holds for random legal play from the reported deal (Standard, seed 77)', () => {
    for (let trial = 0; trial < 40; trial++) {
      let s = createGame({ seed: 77, names: ['You', 'AI'], setup: PRESETS[1].setup });
      const rand = makeRng(trial);
      for (let step = 0; step < 80 && s.phase !== 'over'; step++) {
        check(s);
        const actor = (s.pending ? s.pending.chooser : s.current) as PlayerId;
        const res = applyAction(s, intentToAction(pick(rand, legalIntents(s, actor)), actor));
        if (!res.ok) throw new Error(res.error);
        s = res.state;
      }
    }
  });

  it('a yellow still on a stand blocks validation even if the setup count is off', () => {
    const s = makeState({ hands: [[[1], ['y2']], [['y3'], [4]]], cut: [[1, 0, 0]] });
    s.setup.yellow.inPlay = 1;
    expect(validatedValues(s)).not.toContain('yellow');
    s.players[0].stands[1].cut[0] = true;
    expect(validatedValues(s)).toContain('yellow');
  });
});
