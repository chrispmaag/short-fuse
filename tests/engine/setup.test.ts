import { describe, expect, it } from 'vitest';
import { createGame } from '../../src/engine/game';
import { buildWireSet, dealWires, drawColored, standOrder, validateSetup } from '../../src/engine/setup';
import { seedToState } from '../../src/engine/rng';
import { PRESETS, type SetupConfig, type Wire } from '../../src/engine/types';

const std = PRESETS.find((p) => p.id === 'standard')!.setup;
const tricky = PRESETS.find((p) => p.id === 'tricky')!.setup;
const cfg = (blueMax: number, red: [number, number], yellow: [number, number]): SetupConfig => ({
  blueMax,
  red: { inPlay: red[0], drawn: red[1] },
  yellow: { inPlay: yellow[0], drawn: yellow[1] },
});
const allWires = (s: ReturnType<typeof createGame>): Wire[] => s.players.flatMap((p) => p.stands.flatMap((st) => st.wires));

describe('validateSetup', () => {
  it('accepts every preset and edge-valid configs', () => {
    for (const p of PRESETS) expect(validateSetup(p.setup)).toBeNull();
    expect(validateSetup(cfg(1, [0, 0], [0, 0]))).toBeNull();
    expect(validateSetup(cfg(12, [11, 11], [4, 11]))).toBeNull();
    expect(validateSetup(cfg(12, [0, 11], [0, 3]))).toBeNull();
  });

  it('rejects bad blueMax, counts and odd yellow', () => {
    expect(validateSetup(cfg(0, [0, 0], [0, 0]))).toMatch(/Blue/);
    expect(validateSetup(cfg(13, [0, 0], [0, 0]))).toMatch(/Blue/);
    expect(validateSetup(cfg(6.5, [0, 0], [0, 0]))).toMatch(/Blue/);
    expect(validateSetup(cfg(12, [2, 1], [0, 0]))).toMatch(/Red/);
    expect(validateSetup(cfg(12, [-1, 0], [0, 0]))).toMatch(/Red/);
    expect(validateSetup(cfg(12, [0, 12], [0, 0]))).toMatch(/Red/);
    expect(validateSetup(cfg(12, [0, 0], [1, 2]))).toMatch(/even/);
    expect(validateSetup(cfg(12, [0, 0], [3, 3]))).toMatch(/even/);
    expect(validateSetup(cfg(12, [0, 0], [2, 1]))).toMatch(/Yellow/);
    expect(validateSetup(null as unknown as SetupConfig)).toBeTruthy();
    expect(validateSetup({ blueMax: 12 } as unknown as SetupConfig)).toMatch(/Red/);
  });
});

describe('R-setup-colored', () => {
  it('draws distinct kinds; markers are certain iff inPlay === drawn; the rest is set aside', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const d = drawColored('red', { inPlay: 1, drawn: 3 }, seedToState(seed));
      expect(d.markers).toHaveLength(3);
      expect(new Set(d.markers.map((m) => m.sort)).size).toBe(3);
      expect(d.markers.every((m) => !m.certain && m.color === 'red')).toBe(true);
      expect(d.inPlay).toHaveLength(1);
      expect(d.setAside).toHaveLength(2);
      const drawnSorts = [...d.inPlay, ...d.setAside].map((w) => w.sort).sort((a, b) => a - b);
      expect(drawnSorts).toEqual(d.markers.map((m) => m.sort));
      for (const m of d.markers) {
        const k = m.sort - 0.5;
        expect(Number.isInteger(k) && k >= 1 && k <= 11).toBe(true);
      }
    }
    const y = drawColored('yellow', { inPlay: 2, drawn: 2 }, seedToState(9));
    expect(y.markers.every((m) => m.certain)).toBe(true);
    expect(y.setAside).toEqual([]);
    expect(y.inPlay.map((w) => w.sort).sort((a, b) => a - b)).toEqual(y.markers.map((m) => m.sort));
    expect(y.inPlay.every((w) => w.color === 'yellow' && Math.round((w.sort % 1) * 10) === 1)).toBe(true);
  });

  it('builds the full wire set', () => {
    const set = buildWireSet(tricky, seedToState(3));
    expect(set.inPlay).toHaveLength(48 + 1 + 2);
    expect(set.setAside).toHaveLength(1 + 1);
    expect(set.markers).toHaveLength(5);
    expect(set.markers.map((m) => m.sort)).toEqual([...set.markers.map((m) => m.sort)].sort((a, b) => a - b));
    for (let n = 1; n <= 12; n++) expect(set.inPlay.filter((w) => w.color === 'blue' && w.sort === n)).toHaveLength(4);
  });
});

describe('R-deal and createGame', () => {
  it('deals round-robin over the captain-first stand order and sorts each stand', () => {
    expect(standOrder(2, 1)).toEqual([
      { player: 1, stand: 0 },
      { player: 1, stand: 1 },
      { player: 0, stand: 0 },
      { player: 0, stand: 1 },
    ]);
    expect(standOrder(3, 2).map((o) => `${o.player}.${o.stand}`)).toEqual(['2.0', '2.1', '0.0', '1.0']);
    expect(standOrder(5, 3).map((o) => o.player)).toEqual([3, 4, 0, 1, 2]);

    // Label wires by deal position to check the round-robin.
    const wires: Wire[] = Array.from({ length: 10 }, (_, i) => ({ color: 'blue', sort: i + 1 }));
    const { stands } = dealWires(wires, 2, 0, seedToState(5));
    const sizes = stands.flat().map((s) => s.length);
    expect(sizes).toEqual([3, 3, 2, 2]);
    for (const s of stands.flat()) expect(s.map((w) => w.sort)).toEqual([...s.map((w) => w.sort)].sort((a, b) => a - b));
  });

  it('creates a game in the setup phase with the right shape', () => {
    const s = createGame({ seed: 42, names: ['Ann', 'Bob'], setup: std });
    expect(s.phase).toBe('setup');
    expect(s.current).toBe(s.captain);
    expect(s.turn).toBe(0);
    expect(s.mistakes).toBe(0);
    expect(s.pending).toBeNull();
    expect(s.outcome).toBeNull();
    expect(s.log).toEqual([]);
    expect(s.infoTokens).toEqual([]);
    expect(s.seed).toBe(42);
    expect(s.players.map((p) => p.stands.length)).toEqual([2, 2]);
    expect(s.players.every((p) => !p.scannerUsed)).toBe(true);
    // 51 wires: the captain's two stands get 13, the other seat 13 + 12.
    const c = s.players[s.captain].stands.map((st) => st.wires.length);
    const o = s.players[1 - s.captain].stands.map((st) => st.wires.length);
    expect(c).toEqual([13, 13]);
    expect(o).toEqual([13, 12]);
    const wires = allWires(s);
    expect(wires.filter((w) => w.color === 'red')).toHaveLength(1);
    expect(wires.filter((w) => w.color === 'yellow')).toHaveLength(2);
    expect(s.markers).toHaveLength(3);
    expect(s.markers.every((m) => m.certain)).toBe(true);
    for (const p of s.players) for (const st of p.stands) {
      expect(st.cut.every((x) => !x)).toBe(true);
      for (let i = 1; i < st.wires.length; i++) expect(st.wires[i].sort).toBeGreaterThanOrEqual(st.wires[i - 1].sort);
    }
  });

  it('keeps set-aside wires out of play for "?" markers', () => {
    const s = createGame({ seed: 7, names: ['Ann', 'Bob'], setup: tricky });
    expect(s.setAside).toHaveLength(2);
    expect(s.markers.filter((m) => !m.certain)).toHaveLength(5);
    const inPlaySorts = new Set(allWires(s).filter((w) => w.color !== 'blue').map((w) => w.sort));
    for (const w of s.setAside) expect(inPlaySorts.has(w.sort)).toBe(false);
    expect(allWires(s)).toHaveLength(51);
  });

  it('is deterministic per seed, varies across seeds, and picks a random captain unless given', () => {
    const a = createGame({ seed: 5, names: ['A', 'B'], setup: std });
    expect(createGame({ seed: 5, names: ['A', 'B'], setup: std })).toEqual(a);
    expect(createGame({ seed: 6, names: ['A', 'B'], setup: std }).players).not.toEqual(a.players);
    const captains = new Set<number>();
    for (let seed = 1; seed <= 40; seed++) captains.add(createGame({ seed, names: ['A', 'B'], setup: std }).captain);
    expect(captains).toEqual(new Set([0, 1]));
    for (const captain of [0, 1] as const) {
      const g = createGame({ seed: 5, names: ['A', 'B'], setup: std, captain });
      expect(g.captain).toBe(captain);
      expect(g.current).toBe(captain);
      expect(g.players[captain].stands[0].wires).toHaveLength(13);
    }
  });

  it('supports 2–5 players with standsFor() stands', () => {
    expect(createGame({ seed: 1, names: ['a', 'b', 'c'], setup: std, captain: 1 }).players.map((p) => p.stands.length)).toEqual([1, 2, 1]);
    expect(createGame({ seed: 1, names: ['a', 'b', 'c', 'd'], setup: std }).players.map((p) => p.stands.length)).toEqual([1, 1, 1, 1]);
    const five = createGame({ seed: 1, names: ['a', 'b', 'c', 'd', 'e'], setup: std });
    expect(allWires(five)).toHaveLength(51);
  });

  it('throws on bad options', () => {
    expect(() => createGame({ seed: 1, names: ['solo'], setup: std })).toThrow();
    expect(() => createGame({ seed: 1, names: ['a', 'b', 'c', 'd', 'e', 'f'], setup: std })).toThrow();
    expect(() => createGame({ seed: 1, names: ['a', 'b'], setup: cfg(12, [0, 0], [1, 1]) })).toThrow(/even/);
    expect(() => createGame({ seed: 1, names: ['a', 'b'], setup: std, captain: 2 as 0 })).toThrow();
  });
});
