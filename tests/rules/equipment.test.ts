import { describe, it, expect } from 'vitest';
import { applyAction, createGame } from '../../src/engine/game';
import { projectView } from '../../src/engine/view';
import { EQUIPMENT } from '../../src/engine/types';
import type { EquipmentId, GameState, LogEntry, PlayerId, SetupConfig } from '../../src/engine/types';
import {
  act,
  buildState,
  choose,
  cutCount,
  cutThen,
  deepFreeze,
  dual,
  expectError,
  isCut,
  namesFor,
  newGame,
  ref,
  setupOf,
  solo,
  useEq,
} from './helpers';
import type { Fixture } from './helpers';

/**
 * 2p table, captain 0 to act.
 *   P0: s0 [2 5 5]   s1 [y3 8 r9]
 *   P1: s0 [1 5 y6]  s1 [7 8 r8]   (+ s2: cut pairs from `unlock`)
 */
const BASE = [
  [['2', '5', '5'], ['y3', '8', 'r9']],
  [['1', '5', 'y6'], ['7', '8', 'r8']],
];
const table = (cards: string[], over: Partial<Fixture> = {}): GameState =>
  buildState({
    stands: BASE,
    equipment: cards,
    unlock: cards.map((c) => EQUIPMENT.find((e) => e.id === c.replace('!', ''))!.value),
    ...over,
  });

const eqOf = (s: GameState, id: EquipmentId) => (s.equipment ?? []).find((c) => c.id === id);
function lastEq(s: GameState): Extract<LogEntry, { type: 'equipment' }> {
  const e = [...s.log].reverse().find((x) => x.type === 'equipment');
  if (!e) throw new Error('no equipment log entry');
  return e as Extract<LogEntry, { type: 'equipment' }>;
}
const custom = (blueMax: number, equipment = true): SetupConfig => ({
  blueMax,
  red: { inPlay: 0, drawn: 0 },
  yellow: { inPlay: 0, drawn: 0 },
  equipment,
});

// ---------------------------------------------------------------------------
describe('R-equipment the draw', () => {
  for (const n of [2, 3, 4, 5]) {
    it(`R-equipment [N=${n}] standard: N distinct unused cards, values from the card list`, () => {
      for (let seed = 1; seed <= 8; seed++) {
        const s = newGame({ seed, players: n, preset: 'standard' });
        const cards = s.equipment ?? [];
        expect(cards.length).toBe(n);
        expect(new Set(cards.map((c) => c.id)).size).toBe(n);
        for (const c of cards) {
          const def = EQUIPMENT.find((e) => e.id === c.id);
          expect(def).toBeDefined();
          expect(c.value).toBe(def!.value);
          expect(c.used).toBe(false);
        }
      }
    });
  }

  it('R-equipment training has no equipment', () => {
    for (const n of [2, 5]) expect(newGame({ players: n, preset: 'training' }).equipment ?? []).toEqual([]);
  });

  it('R-equipment equipment switched off or missing: no cards', () => {
    expect(createGame({ seed: 1, names: namesFor(2), setup: custom(12, false) }).equipment ?? []).toEqual([]);
    const missing: SetupConfig = { blueMax: 12, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } };
    expect(createGame({ seed: 1, names: namesFor(2), setup: missing }).equipment ?? []).toEqual([]);
  });

  it('R-equipment only cards with value ≤ blueMax; all of them when fewer than N qualify', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const six = createGame({ seed, names: namesFor(3), setup: custom(6) });
      expect(six.equipment!.length).toBe(3);
      for (const c of six.equipment!) expect(c.value).toBeLessThanOrEqual(6);
      const three = createGame({ seed, names: namesFor(5), setup: custom(3) });
      expect(three.equipment!.map((c) => c.id).sort()).toEqual(['mismatchTag', 'tripleScanner', 'wireSwap']);
      const one = createGame({ seed, names: namesFor(2), setup: custom(1) });
      expect(one.equipment!.map((c) => c.id)).toEqual(['mismatchTag']);
    }
  });

  it('R-equipment the draw is random (varies with the seed) and deterministic', () => {
    const draws = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const a = newGame({ seed, preset: 'hard' }).equipment;
      expect(newGame({ seed, preset: 'hard' }).equipment).toEqual(a);
      draws.add(JSON.stringify((a ?? []).map((c) => c.id).sort()));
    }
    expect(draws.size).toBeGreaterThan(3);
  });

  it('R-equipment cards are drawn after the deal: switching equipment on does not change the deal', () => {
    for (let seed = 1; seed <= 10; seed++) {
      for (const n of [2, 3]) {
        const off = createGame({ seed, names: namesFor(n), setup: { ...setupOf('tricky'), equipment: false } });
        const on = createGame({ seed, names: namesFor(n), setup: setupOf('tricky') });
        expect(on.captain).toBe(off.captain);
        expect(on.players.map((p) => p.stands)).toEqual(off.players.map((p) => p.stands));
        expect(on.markers).toEqual(off.markers);
        expect(on.setAside).toEqual(off.setAside);
      }
    }
  });

  it('R-equipment the view lists the cards, locked and unused at the start', () => {
    const s = newGame({ seed: 4, preset: 'standard' });
    for (const p of [0, 1] as PlayerId[]) {
      const v = projectView(s, p);
      expect(v.equipment.map((c) => c.id)).toEqual(s.equipment!.map((c) => c.id));
      for (const c of v.equipment) {
        expect(c.used).toBe(false);
        expect(c.unlocked).toBe(false);
      }
      expect(v.labels).toEqual([]);
      expect(v.stabilized).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
describe('R-eq-unlock unlocking and single use', () => {
  const rewind = useEq(0, { id: 'fuseRewind' });

  it('R-eq-unlock locked with fewer than 2 blue wires of the card value cut (EQUIPMENT_LOCKED)', () => {
    const none = buildState({ stands: BASE, equipment: ['fuseRewind'], mistakes: 1 });
    expectError(none, rewind, 'EQUIPMENT_LOCKED');
    const one = buildState({ stands: [[['2', '5', '6*'], ['8']], [['1', '5'], ['7']]], equipment: ['fuseRewind'], mistakes: 1 });
    expectError(one, rewind, 'EQUIPMENT_LOCKED');
    expect(projectView(one, 0).equipment[0].unlocked).toBe(false);
  });

  it('R-eq-unlock two cut wires of the value unlock it, even on different hands', () => {
    const s = buildState({ stands: [[['2', '5', '6*'], ['8']], [['1', '6*'], ['7']]], equipment: ['fuseRewind'], mistakes: 1 });
    expect(projectView(s, 1).equipment[0].unlocked).toBe(true);
    const next = act(s, rewind);
    expect(next.mistakes).toBe(0);
    expect(eqOf(next, 'fuseRewind')!.used).toBe(true);
  });

  it('R-eq-unlock a card unlocks during play once the second wire of its value is cut', () => {
    let s = buildState({ stands: [[['2', '6'], ['8']], [['1', '6'], ['8']]], equipment: ['fuseRewind'], mistakes: 1 });
    expectError(s, rewind, 'EQUIPMENT_LOCKED');
    s = act(s, dual(0, [ref(1, 0, 1)], 6));
    expect(projectView(s, 0).equipment[0].unlocked).toBe(true);
    expect(act(s, useEq(1, { id: 'fuseRewind' })).mistakes).toBe(0);
  });

  it('R-eq-unlock each card is used once (EQUIPMENT_USED)', () => {
    const s = act(table(['fuseRewind'], { mistakes: 1 }), rewind);
    expectError(s, useEq(1, { id: 'fuseRewind' }), 'EQUIPMENT_USED');
    expectError(table(['!fuseRewind'], { mistakes: 1 }), rewind, 'EQUIPMENT_USED');
    expect(projectView(s, 0).equipment[0].used).toBe(true);
  });

  it('R-eq-unlock a card not on the board, or unknown, is NO_SUCH_EQUIPMENT', () => {
    expectError(table(['markerPen'], { mistakes: 1, unlock: [4, 6] }), rewind, 'NO_SUCH_EQUIPMENT');
    expectError(table(['fuseRewind']), useEq(0, { id: 'laserCutter' }), 'NO_SUCH_EQUIPMENT');
  });
});

// ---------------------------------------------------------------------------
describe('R-eq-timing when cards can be used', () => {
  it('R-eq-timing an anytime card can be used off-turn and does not end the turn', () => {
    const s = table(['fuseRewind'], { mistakes: 1, turn: 3 });
    const next = act(s, useEq(1, { id: 'fuseRewind' }));
    expect(next.current).toBe(0);
    expect(next.turn).toBe(3);
    expect(next.mistakes).toBe(0);
    expect(lastEq(next)).toMatchObject({ type: 'equipment', player: 1, id: 'fuseRewind', mistakes: 0 });
  });

  it('R-eq-timing an anytime card used by the current player does not end the turn; they still act', () => {
    let s = act(table(['fuseRewind', 'markerPen'], { mistakes: 1, turn: 3 }), useEq(0, { id: 'fuseRewind' }));
    expect(s.current).toBe(0);
    expect(s.turn).toBe(3);
    s = act(s, useEq(0, { id: 'markerPen', at: { stand: 0, slot: 0 } })); // several in a row
    expect(s.current).toBe(0);
    s = cutThen(s, dual(0, [ref(1, 0, 1)], 5));
    expect(s.current).toBe(1);
    expect(s.turn).toBe(4);
  });

  it('R-eq-timing your-turn and start-of-turn cards are refused off-turn (NOT_YOUR_TURN)', () => {
    const s = table(['handOff', 'shockAbsorber', 'tripleScanner', 'standSweep', 'eitherOrProbe']);
    expectError(s, useEq(1, { id: 'handOff', next: 0 }), 'NOT_YOUR_TURN');
    expectError(s, useEq(1, { id: 'shockAbsorber' }), 'NOT_YOUR_TURN');
  });

  it('R-eq-timing no card during setup', () => {
    const s = buildState({ phase: 'setup', stands: BASE, equipment: ['fuseRewind'], unlock: [6], mistakes: 1 });
    expectError(s, useEq(0, { id: 'fuseRewind' }), 'WRONG_PHASE');
  });

  it('R-eq-timing no card while a choice is pending (PENDING_CHOICE), from anyone', () => {
    const s = act(table(['fuseRewind'], { mistakes: 0 }), dual(0, [ref(1, 0, 0), ref(1, 1, 0)], 5));
    expect(s.pending?.kind).toBe('scannerInfo');
    expectError(s, useEq(0, { id: 'fuseRewind' }), 'PENDING_CHOICE');
    expectError(s, useEq(1, { id: 'fuseRewind' }), 'PENDING_CHOICE');
  });

  it('R-eq-timing no card once the game is over (GAME_OVER)', () => {
    const s = act(table(['fuseRewind'], { mistakes: 1 }), dual(0, [ref(1, 1, 2)], 8));
    expect(s.phase).toBe('over');
    expectError(s, useEq(0, { id: 'fuseRewind' }), 'GAME_OVER');
  });
});

// ---------------------------------------------------------------------------
describe('Cards used through useEquipment', () => {
  it('R-eq-markerPen an info token with the true number on your own uncut blue wire (any seat)', () => {
    const a = act(table(['markerPen']), useEq(0, { id: 'markerPen', at: { stand: 1, slot: 1 } }));
    expect(a.infoTokens).toEqual([{ at: ref(0, 1, 1), value: 8 }]);
    expect(lastEq(a).info).toEqual({ at: ref(0, 1, 1), value: 8 });
    const b = act(table(['markerPen']), useEq(1, { id: 'markerPen', at: { stand: 0, slot: 0 } }));
    expect(b.infoTokens).toEqual([{ at: ref(1, 0, 0), value: 1 }]);
    expect(b.current).toBe(0);
  });

  it('R-eq-markerPen not on yellow, red, cut or missing wires (BAD_EQUIPMENT_USE)', () => {
    const s = table(['markerPen'], { stands: [[['2', '5*', '5'], ['y3', '8', 'r9']], BASE[1]] });
    for (const at of [{ stand: 1, slot: 0 }, { stand: 1, slot: 2 }, { stand: 0, slot: 1 }, { stand: 0, slot: 7 }, { stand: 5, slot: 0 }]) {
      expectError(s, useEq(0, { id: 'markerPen', at }), 'BAD_EQUIPMENT_USE');
    }
  });

  it('R-eq-fuseRewind takes one mistake back; refused with no mistakes', () => {
    expect(act(table(['fuseRewind'], { mistakes: 1 }), useEq(0, { id: 'fuseRewind' })).mistakes).toBe(0);
    expectError(table(['fuseRewind'], { mistakes: 0 }), useEq(0, { id: 'fuseRewind' }), 'BAD_EQUIPMENT_USE');
  });

  it('R-eq-fuseRewind after a rewind, a 2-player team survives another mistake', () => {
    let s = act(table(['fuseRewind'], { mistakes: 1 }), useEq(1, { id: 'fuseRewind' }));
    s = act(s, dual(0, [ref(1, 0, 0)], 5));
    expect(s.phase).toBe('play');
    expect(s.mistakes).toBe(1);
  });

  it('R-eq-recharge restores one or two spent Dual Scanners', () => {
    const one = act(table(['recharge'], { scannerUsed: [1] }), useEq(0, { id: 'recharge', seats: [1] }));
    expect(one.players[1].scannerUsed).toBe(false);
    expect(lastEq(one).seats).toEqual([1]);
    const two = act(table(['recharge'], { scannerUsed: [0, 1] }), useEq(1, { id: 'recharge', seats: [0, 1] }));
    expect(two.players.map((p) => p.scannerUsed)).toEqual([false, false]);
    expect(two.current).toBe(0);
  });

  it('R-eq-recharge refused for no seats, too many, duplicates, unspent scanners or unknown seats', () => {
    const s = table(['recharge'], { scannerUsed: [0] });
    for (const seats of [[], [0, 0], [0, 1], [1], [0, 1, 1], [7]]) {
      expectError(s, useEq(0, { id: 'recharge', seats }), 'BAD_EQUIPMENT_USE');
    }
  });

  it('R-eq-teamPing every stand answers whether it holds an uncut blue wire of the number', () => {
    const s = act(table(['teamPing']), useEq(1, { id: 'teamPing', value: 5 }));
    // P1's third stand is the fully cut unlock stand (8* 8*)
    expect(lastEq(s).ping).toEqual({ value: 5, answers: [[true, false], [true, false, false]] });
    const e = act(table(['teamPing']), useEq(0, { id: 'teamPing', value: 8 }));
    expect(lastEq(e).ping).toEqual({ value: 8, answers: [[false, true], [false, true, false]] });
    expect(e.current).toBe(0);
    for (const p of [0, 1] as PlayerId[]) expect(projectView(e, p).log).toEqual(e.log);
  });

  it('R-eq-teamPing cut wires and yellow/red never answer yes', () => {
    const s = buildState({
      stands: [[['2', '5*', 'y5'], ['8']], [['1', '5*'], ['r5']]],
      equipment: ['teamPing'],
      unlock: [8],
    });
    const next = act(s, useEq(0, { id: 'teamPing', value: 5 }));
    expect(lastEq(next).ping!.answers).toEqual([[false, false], [false, false, false]]);
  });

  it('R-eq-teamPing the number must be 1..blueMax', () => {
    const s = table(['teamPing'], { setup: { blueMax: 9, red: { inPlay: 2, drawn: 2 }, yellow: { inPlay: 2, drawn: 2 } } });
    for (const value of [0, 10, 13, 2.5, 'yellow']) {
      expectError(s, useEq(0, { id: 'teamPing', value }), 'BAD_EQUIPMENT_USE');
    }
  });

  it('R-eq-handOff the turn passes to the chosen teammate; nothing is cut', () => {
    const s = act(table(['handOff'], { turn: 5 }), useEq(0, { id: 'handOff', next: 1 }));
    expect(s.current).toBe(1);
    expect(s.turn).toBe(6);
    expect(cutCount(s)).toBe(cutCount(table(['handOff'])));
    expect(s.mistakes).toBe(0);
    expect(lastEq(s)).toMatchObject({ id: 'handOff', next: 1, player: 0 });
  });

  it('R-eq-handOff never to yourself, an empty hand or a non-seat (BAD_EQUIPMENT_USE)', () => {
    expectError(table(['handOff']), useEq(0, { id: 'handOff', next: 0 }), 'BAD_EQUIPMENT_USE');
    expectError(table(['handOff']), useEq(0, { id: 'handOff', next: 4 }), 'BAD_EQUIPMENT_USE');
    const s = buildState({ stands: [[['5', '5']], [['1', '2']], [['3*', '4*']]], equipment: ['handOff'], unlock: [11] });
    expectError(s, useEq(0, { id: 'handOff', next: 2 }), 'BAD_EQUIPMENT_USE');
  });

  it('R-eq-handOff 3 players: play continues clockwise from the chosen seat', () => {
    let s = buildState({
      stands: [[['1', '2', '3'], ['4']], [['1', '2', '3']], [['1', '2', '3', '4']]],
      equipment: ['handOff'],
      unlock: [11],
    });
    s = act(s, useEq(0, { id: 'handOff', next: 2 }));
    expect(s.current).toBe(2);
    s = act(s, dual(2, [ref(0, 0, 0)], 1));
    expect(s.current).toBe(0);
    s = act(s, dual(0, [ref(1, 0, 1)], 2));
    expect(s.current).toBe(1);
  });

  it('R-eq-shockAbsorber activates protection for the current turn only', () => {
    const s = act(table(['shockAbsorber'], { turn: 2 }), useEq(0, { id: 'shockAbsorber' }));
    expect(s.stabilized).toBe(true);
    expect(s.current).toBe(0);
    expect(s.turn).toBe(2);
    expect(projectView(s, 1).stabilized).toBe(true);
    expectError(s, useEq(0, { id: 'shockAbsorber' }), ['BAD_EQUIPMENT_USE', 'EQUIPMENT_USED']);
    // not already active (an unused card while protection is on)
    expectError(table(['shockAbsorber'], { stabilized: true }), useEq(0, { id: 'shockAbsorber' }), 'BAD_EQUIPMENT_USE');
  });

  it('R-eq-shockAbsorber a missed blue cut costs no mistake but still places the token; protection then ends', () => {
    let s = act(table(['shockAbsorber'], { mistakes: 1 }), useEq(0, { id: 'shockAbsorber' }));
    s = act(s, dual(0, [ref(1, 0, 0)], 5));
    expect(s.phase).toBe('play');
    expect(s.mistakes).toBe(1);
    expect(s.infoTokens).toEqual([{ at: ref(1, 0, 0), value: 1 }]);
    expect(s.current).toBe(1);
    expect(s.stabilized ?? false).toBe(false);
    const e = [...s.log].reverse().find((x) => x.type === 'dualCut');
    expect(e).toMatchObject({ success: false, stabilized: true });
  });

  it('R-eq-shockAbsorber a red target does not explode and stays hidden (no token)', () => {
    let s = act(table(['shockAbsorber']), useEq(0, { id: 'shockAbsorber' }));
    s = act(s, dual(0, [ref(1, 1, 2)], 8));
    expect(s.phase).toBe('play');
    expect(s.outcome).toBeNull();
    expect(isCut(s, ref(1, 1, 2))).toBe(false);
    expect(s.infoTokens).toEqual([]);
    expect(s.mistakes).toBe(0);
    expect(projectView(s, 0).seats[1].stands[1][2].wire).toBeNull();
    expect(s.current).toBe(1);
  });

  it('R-eq-shockAbsorber a successful cut is unaffected; protection also ends after a solo cut', () => {
    let s = act(table(['shockAbsorber']), useEq(0, { id: 'shockAbsorber' }));
    s = cutThen(s, dual(0, [ref(1, 0, 1)], 5));
    expect(isCut(s, ref(1, 0, 1))).toBe(true);
    expect(s.stabilized ?? false).toBe(false);
    let t = buildState({ stands: [[['5', '5'], ['8']], [['1'], ['8']]], equipment: ['shockAbsorber'], unlock: [9] });
    t = act(t, useEq(0, { id: 'shockAbsorber' }));
    t = act(t, solo(0, 5));
    expect(t.stabilized ?? false).toBe(false);
  });

  it('R-eq-shockAbsorber at the detonator limit − 1 a miss does not lose', () => {
    let s = act(table(['shockAbsorber'], { mistakes: 1 }), useEq(0, { id: 'shockAbsorber' }));
    s = act(s, dual(0, [ref(1, 0, 0)], 2));
    expect(s.phase).toBe('play');
  });

  it('R-eq-shockAbsorber protection ends when the turn is handed off', () => {
    let s = act(table(['shockAbsorber', 'handOff']), useEq(0, { id: 'shockAbsorber' }));
    s = act(s, useEq(0, { id: 'handOff', next: 1 }));
    expect(s.current).toBe(1);
    expect(s.stabilized ?? false).toBe(false);
    expect(projectView(s, 0).stabilized).toBe(false);
  });

  it('R-eq-shockAbsorber may follow an anytime card in the same turn', () => {
    let s = act(table(['fuseRewind', 'shockAbsorber'], { mistakes: 1 }), useEq(0, { id: 'fuseRewind' }));
    s = act(s, useEq(0, { id: 'shockAbsorber' }));
    expect(s.stabilized).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('R-labels match and mismatch tags', () => {
  const tag = (p: number, id: 'matchTag' | 'mismatchTag', stand: number, slot: number) =>
    useEq(p, { id, at: { stand, slot } });

  it('R-eq-matchTag tags two neighbouring equal wires of your own; public in the view', () => {
    const s = act(table(['matchTag']), tag(0, 'matchTag', 0, 1));
    const label = { kind: 'equal', player: 0, stand: 0, slot: 1 };
    expect(s.labels).toEqual([label]);
    expect(lastEq(s).label).toEqual(label);
    for (const p of [0, 1] as PlayerId[]) expect(projectView(s, p).labels).toEqual([label]);
    expect(s.current).toBe(0);
  });

  it('R-eq-matchTag refused on different values, the last slot or a missing stand', () => {
    const s = table(['matchTag']);
    expectError(s, tag(0, 'matchTag', 0, 0), 'BAD_EQUIPMENT_USE');
    expectError(s, tag(0, 'matchTag', 0, 2), 'BAD_EQUIPMENT_USE');
    expectError(s, tag(0, 'matchTag', 4, 0), 'BAD_EQUIPMENT_USE');
  });

  it('R-eq-matchTag one wire may be cut, not both', () => {
    const one = buildState({ stands: [[['2', '5*', '5'], ['8']], [['1'], ['7']]], equipment: ['matchTag'], unlock: [12] });
    expect(act(one, tag(0, 'matchTag', 0, 1)).labels).toHaveLength(1);
    const both = buildState({ stands: [[['2', '5*', '5*'], ['8']], [['1'], ['7']]], equipment: ['matchTag'], unlock: [12] });
    expectError(both, tag(0, 'matchTag', 0, 1), 'BAD_EQUIPMENT_USE');
  });

  it('R-eq-matchTag two yellows (or two reds) of different kinds count as the same', () => {
    const s = buildState({ stands: [[['y2', 'y4', 'r6', 'r7'], ['8']], [['1'], ['7']]], equipment: ['matchTag', 'mismatchTag'], unlock: [1, 12] });
    expect(act(s, tag(0, 'matchTag', 0, 0)).labels).toHaveLength(1);
    expect(act(s, tag(0, 'matchTag', 0, 2)).labels).toHaveLength(1);
    expectError(s, tag(0, 'mismatchTag', 0, 0), 'BAD_EQUIPMENT_USE');
    expectError(s, tag(0, 'mismatchTag', 0, 2), 'BAD_EQUIPMENT_USE');
    expect(act(s, tag(0, 'mismatchTag', 0, 1)).labels).toEqual([{ kind: 'notEqual', player: 0, stand: 0, slot: 1 }]);
  });

  it('R-eq-mismatchTag tags two neighbouring different wires of your own, off-turn too', () => {
    const s = act(table(['mismatchTag']), tag(1, 'mismatchTag', 0, 1));
    expect(s.labels).toEqual([{ kind: 'notEqual', player: 1, stand: 0, slot: 1 }]);
    expect(s.current).toBe(0);
    expectError(table(['mismatchTag']), tag(0, 'mismatchTag', 0, 1), 'BAD_EQUIPMENT_USE');
  });

  it('R-labels a pair carries at most one tag', () => {
    const s = table(['matchTag'], { labels: [{ kind: 'equal', player: 0, stand: 0, slot: 1 }] });
    expectError(s, tag(0, 'matchTag', 0, 1), 'BAD_EQUIPMENT_USE');
  });
});

// ---------------------------------------------------------------------------
describe('R-errors equipment error codes', () => {
  it('R-errors each equipment error code is returned where it applies', () => {
    const cases: [GameState, ReturnType<typeof useEq>, string][] = [
      [table(['markerPen']), useEq(0, { id: 'fuseRewind' }), 'NO_SUCH_EQUIPMENT'],
      [buildState({ stands: BASE, equipment: ['fuseRewind'], mistakes: 1 }), useEq(0, { id: 'fuseRewind' }), 'EQUIPMENT_LOCKED'],
      [table(['!fuseRewind'], { mistakes: 1 }), useEq(0, { id: 'fuseRewind' }), 'EQUIPMENT_USED'],
      [table(['fuseRewind']), useEq(0, { id: 'fuseRewind' }), 'BAD_EQUIPMENT_USE'],
      [table(['handOff']), useEq(1, { id: 'handOff', next: 0 }), 'NOT_YOUR_TURN'],
    ];
    for (const [s, a, code] of cases) {
      const r = applyAction(s, a);
      expect(r.ok ? 'ok' : r.code, JSON.stringify(a)).toBe(code);
    }
  });

  it('R-purity equipment uses leave a frozen input untouched', () => {
    const s = table(['fuseRewind', 'markerPen', 'matchTag', 'wireSwap'], { mistakes: 1 });
    const before = JSON.stringify(s);
    deepFreeze(s);
    for (const a of [
      useEq(0, { id: 'fuseRewind' }),
      useEq(1, { id: 'markerPen', at: { stand: 0, slot: 1 } }),
      useEq(0, { id: 'matchTag', at: { stand: 0, slot: 1 } }),
      useEq(0, { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 1 }),
    ]) {
      applyAction(s, a);
      expect(JSON.stringify(s)).toBe(before);
    }
    const p = act(table(['wireSwap']), useEq(0, { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 1 }));
    const pb = JSON.stringify(p);
    act(p, choose(1, 0));
    expect(JSON.stringify(p)).toBe(pb);
  });
});
