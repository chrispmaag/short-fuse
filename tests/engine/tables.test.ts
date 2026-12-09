/** Ruling 21 (R-table-size): every rule at 2–5 seats. */
import { describe, expect, it } from 'vitest';
import { applyAction, createGame } from '../../src/engine/game';
import { standOrder } from '../../src/engine/setup';
import { projectView } from '../../src/engine/view';
import { PRESETS, detonatorLimit, standsFor, type Action, type GameState, type PlayerId, type Result, type SetupConfig } from '../../src/engine/types';
import { makeState, ref } from './fixtures';
import { playAIGame } from './sim';

const setupOf = (id: string): SetupConfig => PRESETS.find((p) => p.id === id)!.setup;
const names = (n: number) => Array.from({ length: n }, (_, i) => `P${i}`);

function ok(res: Result): GameState {
  if (!res.ok) throw new Error(`expected ok, got ${res.code}: ${res.error}`);
  return res.state;
}
const code = (res: Result): string => (res.ok ? 'OK' : res.code);
const act = (s: GameState, a: Action) => ok(applyAction(s, a));

describe('table sizes 2–5', () => {
  it('stand split: 2p → 2 each; 3p → captain 2, others 1; 4–5p → 1 each', () => {
    expect([2, 3, 4, 5].map((n) => [standsFor(n, true), standsFor(n, false)])).toEqual([
      [2, 2],
      [2, 1],
      [1, 1],
      [1, 1],
    ]);
    for (const n of [2, 3, 4, 5]) {
      for (let captain = 0; captain < n; captain++) {
        const s = createGame({ seed: 10 + captain, names: names(n), setup: setupOf('standard'), captain: captain as PlayerId });
        expect(s.players.map((p) => p.stands.length)).toEqual(s.players.map((p) => standsFor(n, p.id === captain)));
      }
    }
  });

  it('deal: round-robin from the captain’s stands, clockwise; earlier stands get the extra wires', () => {
    for (const n of [2, 3, 4, 5]) {
      for (let captain = 0; captain < n; captain++) {
        const order = standOrder(n, captain as PlayerId);
        expect(order[0]).toEqual({ player: captain, stand: 0 });
        expect(order.map((o) => o.player)).toEqual(
          order.map((_, i) => order[i].player).sort((a, b) => ((a - captain + n) % n) - ((b - captain + n) % n)),
        );
        for (const id of ['training', 'standard', 'hard']) {
          const s = createGame({ seed: 5 * n + captain, names: names(n), setup: setupOf(id), captain: captain as PlayerId });
          const sizes = order.map((o) => s.players[o.player].stands[o.stand].wires.length);
          const total = sizes.reduce((a, b) => a + b, 0);
          expect(sizes).toEqual(order.map((_, k) => Math.floor(total / order.length) + (k < total % order.length ? 1 : 0)));
          for (const p of s.players) for (const st of p.stands) for (let i = 1; i < st.wires.length; i++) expect(st.wires[i - 1].sort).toBeLessThanOrEqual(st.wires[i].sort);
        }
      }
    }
  });

  it('equipment count and detonator limit = player count; setup tokens go captain first, clockwise', () => {
    for (const n of [2, 3, 4, 5]) {
      let s = createGame({ seed: 40 + n, names: names(n), setup: setupOf('standard'), captain: (n - 1) as PlayerId });
      expect(s.equipment).toHaveLength(n);
      expect(detonatorLimit(n)).toBe(n);
      expect(projectView(s, 0).mistakeLimit).toBe(n);
      const placed: PlayerId[] = [];
      while (s.phase === 'setup') {
        const p = s.current;
        placed.push(p);
        const st = s.players[p].stands.findIndex((x) => x.wires.some((w) => w.color === 'blue'));
        const slot = s.players[p].stands[st].wires.findIndex((w) => w.color === 'blue');
        s = act(s, { type: 'setupInfo', player: p, wire: { stand: st, slot } });
      }
      expect(placed).toEqual(Array.from({ length: n }, (_, i) => ((n - 1 + i) % n) as PlayerId));
      expect(s.current).toBe(n - 1);
      expect(s.turn).toBe(1);
    }
  });

  it('setup tokens and turns skip seats without wires', () => {
    // Bob (1) has only a red wire: no setup token. Then Bob's hand empties and turns skip him.
    const setup = makeState({ hands: [[[2, 5]], [['r3']], [[2, 7]], [[5, 7]]], phase: 'setup' });
    let s = act(setup, { type: 'setupInfo', player: 0, wire: { stand: 0, slot: 0 } });
    expect(s.current).toBe(2);
    s = act(s, { type: 'setupInfo', player: 2, wire: { stand: 0, slot: 1 } });
    s = act(s, { type: 'setupInfo', player: 3, wire: { stand: 0, slot: 0 } });
    expect(s.phase).toBe('play');
    expect(s.current).toBe(0);

    const t = makeState({ hands: [[[2, 5]], [[3]], [[2, 7]], [[3, 5, 7]]], cut: [[1, 0, 0]] });
    const after = act(t, { type: 'dualCut', player: 0, targets: [ref(2, 0, 0)], value: 2 });
    expect(after.current).toBe(2); // seat 1 has nothing left
    const wrap = makeState({ hands: [[[2, 5]], [[3]], [[2, 7]], [[3, 5, 7]]], cut: [[1, 0, 0]], current: 3 });
    expect(act(wrap, { type: 'dualCut', player: 3, targets: [ref(0, 0, 1)], value: 5 }).current).toBe(0);
    const toTwo = makeState({ hands: [[[2, 5]], [[3]], [[2, 7]], [[3, 5, 7]]], cut: [[1, 0, 0], [0, 0, 0], [0, 0, 1]], current: 3 });
    expect(act(toTwo, { type: 'dualCut', player: 3, targets: [ref(2, 0, 1)], value: 7 }).current).toBe(2);
  });

  it('dual cut on any teammate; detectors on exactly one teammate (5 seats)', () => {
    const s = makeState({ hands: [[[2, 4]], [[1, 3]], [[2, 6]], [[4, 8]], [[3, 6]]] });
    // A seat across the table.
    const far = act(s, { type: 'dualCut', player: 0, targets: [ref(3, 0, 0)], value: 4 });
    expect(far.players[3].stands[0].cut).toEqual([true, false]);
    expect(far.current).toBe(1);
    // Dual Scanner on two seats → refused; on one seat → fine.
    expect(code(applyAction(s, { type: 'dualCut', player: 0, targets: [ref(2, 0, 0), ref(3, 0, 0)], value: 2 }))).toBe('BAD_TARGET');
    const scan = act(s, { type: 'dualCut', player: 0, targets: [ref(4, 0, 0), ref(4, 0, 1)], value: 2 });
    expect(scan.mistakes).toBe(1);
    expect(scan.pending).toMatchObject({ kind: 'scannerInfo', chooser: 4 });
  });

  it('4 seats with cards: Hand Off to any seat, Wire Swap with any teammate, Recharge two seats', () => {
    const hands = [[[2, 4, 6]], [[1, 3, 5]], [[2, 7, 8]], [[4, 6, 9]]];
    const base = (extra: Parameters<typeof makeState>[0]['equipment'], current: PlayerId = 0) =>
      makeState({ hands, equipment: extra, unlock: [2, 7, 11], current });

    // Hand Off across the table: seat 2 plays next, then play continues clockwise from it.
    let s = act(base(['handOff']), { type: 'useEquipment', player: 0, use: { id: 'handOff', next: 2 } });
    expect(s.current).toBe(2);
    s = act(s, { type: 'dualCut', player: 2, targets: [ref(0, 0, 0)], value: 2 });
    expect(s.current).toBe(3);
    expect(code(applyAction(base(['handOff']), { type: 'useEquipment', player: 0, use: { id: 'handOff', next: 0 } }))).toBe('BAD_EQUIPMENT_USE');
    expect(code(applyAction(base(['handOff']), { type: 'useEquipment', player: 0, use: { id: 'handOff', next: 4 as PlayerId } }))).toBe('BAD_EQUIPMENT_USE');

    // Wire Swap with seat 3 (not a neighbour), started off-turn by seat 1.
    const swap = act(base(['wireSwap']), { type: 'useEquipment', player: 1, use: { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 3 } });
    expect(swap.pending).toMatchObject({ kind: 'swapGive', chooser: 3, actor: 1 });
    const done = act(swap, { type: 'choose', player: 3, option: 2 });
    expect(done.players[1].stands[0].wires.map((w) => w.sort)).toEqual([3, 5, 9]);
    expect(done.players[3].stands[0].wires.map((w) => w.sort)).toEqual([1, 4, 6]);
    expect(done.current).toBe(0);

    // Recharge two spent scanners at once.
    const spent = base(['recharge']);
    spent.players[1].scannerUsed = true;
    spent.players[3].scannerUsed = true;
    const r = act(spent, { type: 'useEquipment', player: 2, use: { id: 'recharge', seats: [1, 3] } });
    expect(r.players.map((p) => p.scannerUsed)).toEqual([false, false, false, false]);
  });

  it('4 and 5 seat AI games with equipment end, with only legal moves (several seeds)', () => {
    for (const players of [4, 5]) {
      for (const id of ['standard', 'hard']) {
        for (let seed = 1; seed <= 4; seed++) {
          const end = playAIGame(seed, setupOf(id), {
            players,
            onStep: ({ after }) => expect(after.mistakes).toBeLessThanOrEqual(players),
          });
          expect(end.phase).toBe('over');
          expect(end.equipment).toHaveLength(players);
        }
      }
    }
  }, 60000);
});
