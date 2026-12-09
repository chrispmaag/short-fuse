/**
 * R-table-size: 3, 4 and 5 player tables (ruling 21). Hand-built tables use the
 * official stand split unless a test says otherwise.
 */
import { describe, it, expect } from 'vitest';
import { projectView } from '../../src/engine/view';
import { EQUIPMENT, detonatorLimit, standsFor } from '../../src/engine/types';
import type { GameState, PlayerId } from '../../src/engine/types';
import {
  act,
  buildState,
  choose,
  detect,
  dual,
  expectError,
  finishSetup,
  isCut,
  mulberry32,
  newGame,
  playRandom,
  ref,
  seats,
  setupInfo,
  useEq,
} from './helpers';
import type { Fixture } from './helpers';

const BIG = [3, 4, 5];

/** Expected stands per seat, in the user's wording. */
function expectedStands(n: number, captain: number): number[] {
  return seats(n).map((p) => (n === 2 ? 2 : n === 3 ? (p === captain ? 2 : 1) : 1));
}

/** Each seat i holds [i+1, i+1] plus a 12 on the captain's second stand when it has one (captain 0). */
function tableN(n: number, over: Partial<Fixture> = {}): GameState {
  const stands = seats(n).map((p) => {
    const one = [String(p + 1), String(p + 1), '11'];
    return standsFor(n, p === 0) === 2 ? [one, ['12']] : [one];
  });
  return buildState({ stands, ...over });
}
const withCards = (n: number, cards: string[], over: Partial<Fixture> = {}) =>
  tableN(n, { equipment: cards, unlock: cards.map((c) => EQUIPMENT.find((e) => e.id === c)!.value), ...over });

describe('R-stands / R-deal at 3–5 players', () => {
  for (const n of BIG) {
    it(`R-stands [N=${n}] stands per seat match the split for every captain seat`, () => {
      for (const c of seats(n)) {
        const s = newGame({ seed: 3 + c, players: n, captain: c });
        expect(s.players.map((p) => p.stands.length)).toEqual(expectedStands(n, c));
      }
    });

    it(`R-deal [N=${n}] standard: captain's stands first, then clockwise, as equal as possible`, () => {
      for (const c of seats(n)) {
        const s = newGame({ seed: 9, players: n, captain: c });
        const sizes: number[] = [];
        for (let i = 0; i < n; i++) for (const st of s.players[(c + i) % n].stands) sizes.push(st.wires.length);
        const want = n === 5 ? [11, 10, 10, 10, 10] : [13, 13, 13, 12];
        expect(sizes).toEqual(want);
      }
    });

    it(`R-detonator-track [N=${n}] limit ${n}, and ${n} equipment cards with equipment on`, () => {
      expect(detonatorLimit(n)).toBe(n);
      const s = newGame({ seed: 2, players: n, preset: 'hard' });
      expect(s.equipment!.length).toBe(n);
      expect(projectView(s, 0).mistakeLimit).toBe(n);
    });
  }

  it('R-stands 3p with captain 2: seat 2 has 13 + 13, seat 0 has 13, seat 1 has 12', () => {
    const s = newGame({ seed: 1, players: 3, captain: 2 });
    expect(s.players.map((p) => p.stands.map((st) => st.wires.length))).toEqual([[13], [12], [13, 13]]);
  });
});

describe('R-detonator at 3–5 players', () => {
  for (const n of BIG) {
    it(`R-detonator [N=${n}] mistakes 1..${n - 1} are survived; mistake ${n} loses`, () => {
      // every seat in turn names its own value at the next seat's 11 (a miss)
      let s = tableN(n);
      for (let k = 1; k <= n; k++) {
        const p = s.current;
        const next = ((p + 1) % n) as PlayerId;
        s = act(s, dual(p, [ref(next, 0, 2)], p + 1));
        if (k < n) {
          expect(s.phase).toBe('play');
          expect(s.mistakes).toBe(k);
          expect(s.current).toBe(next);
        }
      }
      expect(s.outcome).toEqual({ result: 'lose', reason: 'detonator' });
      expect(s.mistakes).toBe(n);
    });
  }
});

describe('R-setup-info at 3–5 players', () => {
  for (const n of BIG) {
    it(`R-setup-info [N=${n}] one token per seat, captain first then clockwise, then the captain plays`, () => {
      const captain = (n - 2) as PlayerId;
      let s = tableN(n, { phase: 'setup', captain });
      const order: number[] = [];
      while (s.phase === 'setup') {
        order.push(s.current);
        s = act(s, setupInfo(s.current, 0, 0));
      }
      expect(order).toEqual(seats(n).map((i) => (captain + i) % n));
      expect(s.current).toBe(captain);
      expect(s.turn).toBe(1);
      expect(s.infoTokens.length).toBe(n);
    });
  }
});

describe('R-dual / R-detectors with several teammates', () => {
  it('R-dual a dual cut may target any teammate, adjacent or not (4p)', () => {
    // seat 0 holds 1 1 11; seat 2 holds 3 3 11; seat 3 holds 4 4 11
    const s = act(tableN(4), dual(0, [ref(2, 0, 2)], 11));
    expect(isCut(s, ref(2, 0, 2))).toBe(true);
    expect(isCut(s, ref(0, 0, 2))).toBe(true);
    const t = act(tableN(4), dual(0, [ref(3, 0, 0)], 1));
    expect(t.mistakes).toBe(1);
    expect(t.infoTokens).toEqual([{ at: ref(3, 0, 0), value: 4 }]);
  });

  it('R-detectors targets mixing seats are refused (scanner, triple, sweep) at 4p', () => {
    const s = withCards(4, ['tripleScanner', 'standSweep']);
    expectError(s, dual(0, [ref(1, 0, 2), ref(2, 0, 2)], 11), 'BAD_TARGET');
    expectError(s, detect(0, [ref(1, 0, 0), ref(1, 0, 1), ref(3, 0, 2)], 1, { detector: 'triple' }), 'BAD_TARGET');
    expectError(s, detect(0, [ref(2, 0, 0), ref(2, 0, 1), ref(2, 0, 2), ref(3, 0, 0)], 1, { detector: 'sweep' }), 'BAD_TARGET');
  });

  it('R-pending at 5p the targeted teammate chooses; other seats cannot', () => {
    const s = act(tableN(5), dual(0, [ref(3, 0, 0), ref(3, 0, 1)], 1));
    expect(s.pending).toMatchObject({ kind: 'scannerInfo', chooser: 3, actor: 0 });
    for (const q of [0, 1, 2, 4]) expectError(s, choose(q, 0), 'NOT_YOUR_TURN');
    expect(act(s, choose(3, 1)).current).toBe(1);
  });
});

describe('Equipment with several teammates', () => {
  it('R-eq-handOff to a non-adjacent seat (5p); play continues clockwise from it', () => {
    let s = withCards(5, ['handOff']);
    s = act(s, useEq(0, { id: 'handOff', next: 3 }));
    expect(s.current).toBe(3);
    expect(s.turn).toBe(2);
    s = act(s, dual(3, [ref(4, 0, 2)], 11));
    expect(s.current).toBe(4);
    s = act(s, dual(4, [ref(0, 0, 0)], 5)); // a survivable miss
    expect(s.current).toBe(0);
  });

  it('R-eq-wireSwap with a non-adjacent teammate (4p): only that teammate chooses', () => {
    const p = act(withCards(4, ['wireSwap']), useEq(0, { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 2 }));
    expect(p.pending).toMatchObject({ kind: 'swapGive', chooser: 2, actor: 0 });
    for (const q of [0, 1, 3]) expectError(p, choose(q, 0), 'NOT_YOUR_TURN');
    const i = p.pending!.options.findIndex((o) => o.slot === 2); // seat 2's 11
    const s = act(p, choose(2, i));
    expect(s.players[0].stands[0].wires.map((w) => w.sort)).toEqual([1, 11, 11]);
    expect(s.players[2].stands[0].wires.map((w) => w.sort)).toEqual([1, 3, 3]);
    expect(s.players[1].stands).toEqual(withCards(4, ['wireSwap']).players[1].stands);
    expect(s.current).toBe(0);
  });

  it('R-eq-recharge restores two seats at once (4p), from an off-turn seat', () => {
    const s = act(withCards(4, ['recharge'], { scannerUsed: [1, 3] }), useEq(2, { id: 'recharge', seats: [1, 3] }));
    expect(s.players.map((p) => p.scannerUsed)).toEqual([false, false, false, false]);
    expect(s.current).toBe(0);
  });
});

describe('R-turn / R-end at 3–5 players', () => {
  it('R-turn skips one emptied seat (4p)', () => {
    const s0 = buildState({ stands: [[['1', '5']], [['2*', '2*']], [['1', '1']], [['3', '3']]] });
    const s = act(s0, dual(0, [ref(2, 0, 0)], 1));
    expect(s.current).toBe(2);
  });

  it('R-turn skips two emptied seats (5p), including a seat emptied by this very cut', () => {
    const s0 = buildState({ stands: [[['1', '7', '7']], [['1']], [['2*', '2*']], [['3*']], [['4', '4']]] });
    const s = act(s0, dual(0, [ref(1, 0, 0)], 1));
    expect(s.current).toBe(4);
    expect(s.turn).toBe(2);
    const t = act(s, dual(4, [ref(0, 0, 1)], 4));
    expect(t.current).toBe(0);
  });

  it('R-end the team wins when every hand at the table is empty (4p)', () => {
    const s0 = buildState({ stands: [[['5', '6*']], [['1*']], [['5', '7*']], [['r3*']]] });
    const s = act(s0, dual(0, [ref(2, 0, 0)], 5));
    expect(s.outcome).toEqual({ result: 'win' });
  });

  it('R-legal random 5-player games with equipment run to the end with legal moves only', () => {
    for (const seed of [1, 2, 3]) {
      const s = playRandom(finishSetup(newGame({ seed, players: 5, preset: 'hard' })), mulberry32(seed), 600);
      expect(s.phase).toBe('over');
    }
  });
});

describe('R-visibility with several teammates', () => {
  function noLeaks(s: GameState): void {
    const n = s.players.length;
    for (const me of seats(n)) {
      const v = projectView(s, me);
      s.players.forEach((p, pi) =>
        p.stands.forEach((st, si) =>
          st.wires.forEach((w, i) => {
            const slot = v.seats[pi].stands[si][i];
            if (pi === me || st.cut[i]) expect(slot.wire).toEqual(w);
            else expect(slot.wire).toBeNull();
          }),
        ),
      );
      if (s.pending?.kind === 'ownCut' && s.pending.chooser !== me) expect(v.pending!.options).toEqual([]);
      expect(JSON.stringify(v)).not.toMatch(/"seed"|"rng"|"setAside"/);
    }
  }

  for (const n of BIG) {
    it(`R-visibility [N=${n}] no seat sees any other seat's uncut wires during random play`, () => {
      let steps = 0;
      playRandom(finishSetup(newGame({ seed: 5, players: n, preset: 'tricky' })), mulberry32(n), 300, (_p, _a, next) => {
        if (steps++ % 4 === 0 || next.pending?.kind === 'ownCut') noLeaks(next);
      });
    });
  }

  it('R-visibility ownCut options are hidden from every non-chooser (5p)', () => {
    const s0 = buildState({ stands: [[['1', '1', '11']], [['1', '9']], [['3']], [['4']], [['5']]] });
    const p = act(s0, dual(0, [ref(1, 0, 0)], 1));
    expect(p.pending).toMatchObject({ kind: 'ownCut', chooser: 0 });
    expect(projectView(p, 0).pending!.options).toHaveLength(2);
    for (const q of [1, 2, 3, 4] as PlayerId[]) expect(projectView(p, q).pending!.options).toEqual([]);
    noLeaks(p);
  });
});
