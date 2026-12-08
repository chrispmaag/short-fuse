import { describe, it, expect } from 'vitest';
import { createGame } from '../../src/engine/game';
import { validateSetup } from '../../src/engine/setup';
import { PRESETS, detonatorLimit, standsFor } from '../../src/engine/types';
import type { GameState, PlayerId, SetupConfig, Wire } from '../../src/engine/types';
import { namesFor, newGame, seats, setupOf } from './helpers';

const PRESET_IDS = ['training', 'standard', 'tricky', 'hard'];
const COUNTS = [2, 3, 4, 5];

function allWires(s: GameState): Wire[] {
  return s.players.flatMap((p) => p.stands.flatMap((st) => st.wires));
}

/** Stand sizes in deal order: captain's stands first, then each following seat clockwise. */
function dealOrderSizes(s: GameState): number[] {
  const n = s.players.length;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = s.players[(s.captain + i) % n];
    for (const st of p.stands) out.push(st.wires.length);
  }
  return out;
}

describe('Setup validation and presets', () => {
  it('R-presets the four presets exist with the documented setups', () => {
    expect(PRESETS.map((p) => p.id)).toEqual(PRESET_IDS);
    expect({ ...setupOf('training'), equipment: undefined }).toEqual({ blueMax: 6, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 }, equipment: undefined });
    expect(setupOf('training').equipment ?? false).toBe(false);
    expect(setupOf('standard')).toEqual({ blueMax: 12, red: { inPlay: 1, drawn: 1 }, yellow: { inPlay: 2, drawn: 2 }, equipment: true });
    expect(setupOf('tricky')).toEqual({ blueMax: 12, red: { inPlay: 1, drawn: 2 }, yellow: { inPlay: 2, drawn: 3 }, equipment: true });
    expect(setupOf('hard')).toEqual({ blueMax: 12, red: { inPlay: 2, drawn: 2 }, yellow: { inPlay: 4, drawn: 4 }, equipment: true });
  });

  it('R-setup-valid every preset is valid', () => {
    for (const p of PRESETS) expect(validateSetup(p.setup), p.id).toBeNull();
  });

  const ok: [string, SetupConfig][] = [
    ['blueMax 1', { blueMax: 1, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } }],
    ['all 11 red drawn, 3 in play', { blueMax: 12, red: { inPlay: 3, drawn: 11 }, yellow: { inPlay: 0, drawn: 0 } }],
    ['yellow 4 of 11', { blueMax: 12, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 4, drawn: 11 } }],
    ['yellow 0 of 2', { blueMax: 12, red: { inPlay: 0, drawn: 1 }, yellow: { inPlay: 0, drawn: 2 } }],
  ];
  for (const [label, cfg] of ok) {
    it(`R-setup-valid accepts ${label}`, () => expect(validateSetup(cfg)).toBeNull());
  }

  const bad: [string, SetupConfig][] = [
    ['blueMax 0', { blueMax: 0, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } }],
    ['blueMax 13', { blueMax: 13, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } }],
    ['odd yellow', { blueMax: 12, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 1, drawn: 1 } }],
    ['odd yellow 3 of 3', { blueMax: 12, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 3, drawn: 3 } }],
    ['red inPlay > drawn', { blueMax: 12, red: { inPlay: 2, drawn: 1 }, yellow: { inPlay: 0, drawn: 0 } }],
    ['yellow inPlay > drawn', { blueMax: 12, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 2, drawn: 1 } }],
    ['red drawn 12', { blueMax: 12, red: { inPlay: 1, drawn: 12 }, yellow: { inPlay: 0, drawn: 0 } }],
    ['yellow drawn 12', { blueMax: 12, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 2, drawn: 12 } }],
    ['negative red', { blueMax: 12, red: { inPlay: -1, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } }],
  ];
  for (const [label, cfg] of bad) {
    it(`R-setup-valid rejects ${label} (validateSetup message, createGame throws)`, () => {
      const msg = validateSetup(cfg);
      expect(typeof msg).toBe('string');
      expect((msg as string).length).toBeGreaterThan(0);
      expect(() => createGame({ seed: 1, names: namesFor(2), setup: cfg })).toThrow();
    });
  }

  it('R-players createGame accepts 2..5 names and throws on 0, 1 or 6', () => {
    for (const n of COUNTS) expect(newGame({ players: n }).players.length).toBe(n);
    for (const n of [0, 1, 6]) {
      expect(() => createGame({ seed: 1, names: namesFor(5).concat(['F']).slice(0, n), setup: setupOf('standard') })).toThrow();
    }
  });
});

describe('Colored wires, captain, stands and deal', () => {
  for (const id of PRESET_IDS) {
    it(`R-setup-colored [${id}] markers, in-play and set-aside wires follow inPlay of drawn`, () => {
      const cfg = setupOf(id);
      for (let seed = 1; seed <= 15; seed++) {
        const s = newGame({ seed, preset: id });
        const wires = allWires(s);
        for (const color of ['red', 'yellow'] as const) {
          const spec = cfg[color];
          const marks = s.markers.filter((m) => m.color === color);
          expect(marks.length).toBe(spec.drawn);
          const sorts = marks.map((m) => m.sort);
          expect(new Set(sorts).size).toBe(spec.drawn);
          const frac = color === 'red' ? 0.5 : 0.1;
          for (const m of marks) {
            expect(m.certain).toBe(spec.inPlay === spec.drawn);
            const k = Math.round(m.sort - frac);
            expect(k).toBeGreaterThanOrEqual(1);
            expect(k).toBeLessThanOrEqual(11);
            expect(m.sort).toBeCloseTo(k + frac, 6);
          }
          const inPlay = wires.filter((w) => w.color === color);
          const aside = s.setAside.filter((w) => w.color === color);
          expect(inPlay.length).toBe(spec.inPlay);
          expect(aside.length).toBe(spec.drawn - spec.inPlay);
          const drawnSorts = [...inPlay, ...aside].map((w) => w.sort).sort((a, b) => a - b);
          expect(drawnSorts).toEqual([...sorts].sort((a, b) => a - b));
        }
        expect(s.setAside.every((w) => w.color !== 'blue')).toBe(true);
      }
    });

    it(`R-wires [${id}] blue wires are 1..blueMax, four copies each`, () => {
      const cfg = setupOf(id);
      const s = newGame({ seed: 7, preset: id });
      const blue = allWires(s).filter((w) => w.color === 'blue').map((w) => w.sort);
      expect(blue.length).toBe(4 * cfg.blueMax);
      for (let v = 1; v <= cfg.blueMax; v++) expect(blue.filter((b) => b === v).length).toBe(4);
    });
  }

  it('R-setup-colored the drawn kinds vary with the seed', () => {
    const keys = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) keys.add(JSON.stringify(newGame({ seed, preset: 'tricky' }).markers.map((m) => m.sort).sort()));
    expect(keys.size).toBeGreaterThan(1);
  });

  it('R-captain the captain option is honored; without it the captain is a seated player', () => {
    for (const n of COUNTS) {
      for (const c of seats(n)) expect(newGame({ players: n, captain: c }).captain).toBe(c);
      const s = createGame({ seed: 3, names: namesFor(n), setup: setupOf('standard') });
      expect(s.captain).toBeGreaterThanOrEqual(0);
      expect(s.captain).toBeLessThan(n);
    }
  });

  it('R-stands 2 players: both seats have 2 stands (4 stands in all)', () => {
    for (const c of [0, 1] as PlayerId[]) {
      const s = newGame({ players: 2, captain: c });
      expect(s.players.map((p) => p.stands.length)).toEqual([2, 2]);
    }
  });

  it('R-stands 3 players: only the captain has 2 stands', () => {
    for (const c of seats(3)) {
      const s = newGame({ players: 3, captain: c });
      expect(s.players.map((p) => p.stands.length)).toEqual(seats(3).map((p) => (p === c ? 2 : 1)));
    }
  });

  it('R-stands 4 and 5 players: one stand each; standsFor agrees', () => {
    for (const n of [4, 5]) {
      const s = newGame({ players: n, captain: 1 });
      expect(s.players.every((p) => p.stands.length === 1)).toBe(true);
    }
    for (const n of COUNTS) {
      const s = newGame({ players: n, captain: 0 });
      s.players.forEach((p) => expect(p.stands.length).toBe(standsFor(n, p.id === s.captain)));
    }
  });

  for (const n of COUNTS) {
    for (const id of PRESET_IDS) {
      it(`R-deal [N=${n}, ${id}] every wire dealt; sizes as equal as possible, extras on the captain's stands first`, () => {
        const cfg = setupOf(id);
        const total = 4 * cfg.blueMax + cfg.red.inPlay + cfg.yellow.inPlay;
        for (const captain of seats(n)) {
          const s = newGame({ seed: 11 + captain, players: n, preset: id, captain });
          const sizes = dealOrderSizes(s);
          expect(sizes.reduce((a, b) => a + b, 0)).toBe(total);
          const base = Math.floor(total / sizes.length);
          const extra = total % sizes.length;
          expect(sizes).toEqual(sizes.map((_, i) => base + (i < extra ? 1 : 0)));
        }
      });
    }
  }

  it('R-deal standard 2p with captain 1: captain stands 13+13, other seat 13+12', () => {
    const s = newGame({ seed: 5, players: 2, captain: 1 });
    expect(s.players[1].stands.map((st) => st.wires.length)).toEqual([13, 13]);
    expect(s.players[0].stands.map((st) => st.wires.length)).toEqual([13, 12]);
  });

  it('R-deal standard 3p with captain 2: captain 13+13, then seat 0 gets 13, seat 1 gets 12', () => {
    const s = newGame({ seed: 5, players: 3, captain: 2 });
    expect(s.players[2].stands.map((st) => st.wires.length)).toEqual([13, 13]);
    expect(s.players[0].stands.map((st) => st.wires.length)).toEqual([13]);
    expect(s.players[1].stands.map((st) => st.wires.length)).toEqual([12]);
  });

  it('R-deal every stand is sorted ascending by sort key and starts uncut', () => {
    for (const n of COUNTS) {
      for (let seed = 1; seed <= 10; seed++) {
        const s = newGame({ seed, players: n, preset: 'hard' });
        for (const p of s.players) {
          for (const st of p.stands) {
            expect(st.cut.length).toBe(st.wires.length);
            expect(st.cut.every((c) => c === false)).toBe(true);
            for (let i = 1; i < st.wires.length; i++) expect(st.wires[i].sort).toBeGreaterThanOrEqual(st.wires[i - 1].sort);
          }
        }
      }
    }
  });

  it('R-deal the deal is shuffled (different seeds give different hands)', () => {
    const deals = new Set<string>();
    for (let seed = 1; seed <= 10; seed++) deals.add(JSON.stringify(newGame({ seed, captain: 0 }).players.map((p) => p.stands)));
    expect(deals.size).toBeGreaterThan(1);
  });

  it('R-setup-info a new game opens in setup with the captain to act, no mistakes, no tokens, scanners unused', () => {
    for (const n of COUNTS) {
      const s = newGame({ players: n, captain: (n - 1) as PlayerId });
      expect(s.phase).toBe('setup');
      expect(s.current).toBe(n - 1);
      expect(s.mistakes).toBe(0);
      expect(s.infoTokens).toEqual([]);
      expect(s.pending).toBeNull();
      expect(s.outcome).toBeNull();
      expect(s.players.every((p) => p.scannerUsed === false)).toBe(true);
    }
  });

  it('R-detonator-track the limit equals the player count', () => {
    for (const n of COUNTS) expect(detonatorLimit(n)).toBe(n);
  });
});

describe('Determinism', () => {
  it('R-determinism same options give the same game', () => {
    for (const n of COUNTS) {
      for (const id of PRESET_IDS) {
        const a = createGame({ seed: 4242, names: namesFor(n), setup: setupOf(id) });
        const b = createGame({ seed: 4242, names: namesFor(n), setup: setupOf(id) });
        expect(b).toEqual(a);
      }
    }
  });
});
