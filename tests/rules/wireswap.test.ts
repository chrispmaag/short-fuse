import { describe, it, expect } from 'vitest';
import { legalIntents } from '../../src/engine/game';
import { projectView } from '../../src/engine/view';
import type { GameState, InfoToken, LogEntry, WireLabel, WireRef } from '../../src/engine/types';
import { act, buildState, choose, dual, expectError, parseWire, ref, useEq } from './helpers';
import type { Fixture } from './helpers';

/**
 * 2p table, captain 0 to act. The Wire Swap (2) is unlocked through an extra cut stand on P1 (index 2).
 *   P0: s0 [2 5 9]   s1 [y3 8]
 *   P1: s0 [1 5 7]   s1 [8 10]
 */
const P0 = [['2', '5', '9'], ['y3', '8']];
const P1 = [['1', '5', '7'], ['8', '10']];
const table = (over: Partial<Fixture> = {}): GameState =>
  buildState({ stands: [P0, P1], equipment: ['wireSwap'], unlock: [2], ...over });

const swap = (player: number, stand: number, slot: number, withSeat: number) =>
  useEq(player, { id: 'wireSwap', give: { stand, slot }, with: withSeat });

const same = (a: WireRef, b: WireRef) => a.player === b.player && a.stand === b.stand && a.slot === b.slot;
function pick(s: GameState, r: WireRef): number {
  const i = s.pending!.options.findIndex((o) => same(o, r));
  if (i < 0) throw new Error(`ref ${JSON.stringify(r)} not among options`);
  return i;
}
/** Full swap: `player` gives `give`, `withSeat` gives `take`. */
function doSwap(s: GameState, player: number, give: [number, number], withSeat: number, take: WireRef): GameState {
  const p = act(s, swap(player, give[0], give[1], withSeat));
  return act(p, choose(withSeat, pick(p, take)));
}
const codes = (s: GameState, p: number, st: number) => s.players[p].stands[st].wires.map((w) => (w.color === 'blue' ? String(w.sort) : `${w.color[0]}${Math.floor(w.sort)}`));
function swapEntry(s: GameState): Extract<LogEntry, { type: 'equipment' }> {
  const e = [...s.log].reverse().find((x) => x.type === 'equipment' && x.id === 'wireSwap' && x.swap);
  if (!e) throw new Error('no completed wireSwap log entry');
  return e as Extract<LogEntry, { type: 'equipment' }>;
}
const sortJson = <T>(xs: T[]) => xs.map((x) => JSON.stringify(x)).sort();

describe('R-eq-wireSwap starting a swap', () => {
  it('R-eq-wireSwap the teammate must choose among all of their uncut wires (swapGive)', () => {
    const s = act(table({ turn: 4 }), swap(0, 0, 1, 1));
    expect(s.pending).toMatchObject({ kind: 'swapGive', chooser: 1, actor: 0 });
    expect(sortJson(s.pending!.options)).toEqual(
      sortJson([ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2), ref(1, 1, 0), ref(1, 1, 1)]),
    );
    expect(s.current).toBe(0);
    expect(s.turn).toBe(4);
  });

  it('R-eq-wireSwap the given wire must be your own uncut wire', () => {
    const s = table({ stands: [[['2', '5*', '9'], ['y3', '8']], P1] });
    expectError(s, swap(0, 0, 1, 1), 'BAD_EQUIPMENT_USE');
    expectError(s, swap(0, 0, 3, 1), 'BAD_EQUIPMENT_USE');
    expectError(s, swap(0, 4, 0, 1), 'BAD_EQUIPMENT_USE');
  });

  it('R-eq-wireSwap the partner must be another seat with uncut wires', () => {
    expectError(table(), swap(0, 0, 0, 0), 'BAD_EQUIPMENT_USE');
    expectError(table(), swap(0, 0, 0, 3), 'BAD_EQUIPMENT_USE');
    const s = buildState({ stands: [[['2', '5']], [['1', '7']], [['3*', '4*']]], equipment: ['wireSwap'], unlock: [2] });
    expectError(s, swap(0, 0, 0, 2), 'BAD_EQUIPMENT_USE');
  });

  it('R-eq-wireSwap only the chooser may answer; nothing else can happen meanwhile', () => {
    const s = act(table(), swap(0, 0, 1, 1));
    expectError(s, choose(0, 0), 'NOT_YOUR_TURN');
    expectError(s, dual(0, [ref(1, 0, 1)], 5), 'PENDING_CHOICE');
    expectError(s, choose(1, 99), 'BAD_REF');
  });

  it('R-legal while a swap is pending the chooser has one choose per option, the actor nothing', () => {
    const s = act(table(), swap(0, 0, 1, 1));
    const mine = legalIntents(s, 1);
    expect(sortJson(mine)).toEqual(sortJson(s.pending!.options.map((_, i) => ({ type: 'choose', option: i }))));
    expect(legalIntents(s, 0)).toEqual([]);
  });

  it('R-eq-wireSwap any color may be given (yellow here)', () => {
    const s = doSwap(table(), 0, [1, 0], 1, ref(1, 0, 0));
    expect(codes(s, 0, 1)).toEqual(['1', '8']);
    expect(codes(s, 1, 0)).toEqual(['y3', '5', '7']);
  });
});

describe('R-eq-wireSwap the trade', () => {
  it('R-eq-wireSwap each incoming wire is sorted into the stand the outgoing one left', () => {
    const s = doSwap(table(), 0, [0, 1], 1, ref(1, 1, 0)); // P0 gives 5, P1 gives 8
    expect(codes(s, 0, 0)).toEqual(['2', '8', '9']);
    expect(codes(s, 0, 1)).toEqual(['y3', '8']);
    expect(codes(s, 1, 0)).toEqual(['1', '5', '7']);
    expect(codes(s, 1, 1)).toEqual(['5', '10']);
    expect(s.players.flatMap((p) => p.stands.flatMap((st) => st.cut.filter(Boolean))).length).toBe(2); // only the unlock stand
    expect(swapEntry(s).swap).toEqual({
      given: { from: ref(0, 0, 1), to: ref(1, 1, 0) },
      received: { from: ref(1, 1, 0), to: ref(0, 0, 1) },
    });
  });

  it('R-eq-wireSwap next to equal sort keys the incoming wire goes after the last equal one', () => {
    const s0 = table({ infoTokens: [{ at: ref(1, 0, 1), value: 5 }] });
    const s = doSwap(s0, 0, [0, 1], 1, ref(1, 0, 2)); // P0 gives 5, P1 gives 7
    expect(codes(s, 0, 0)).toEqual(['2', '7', '9']);
    expect(codes(s, 1, 0)).toEqual(['1', '5', '5']);
    expect(swapEntry(s).swap!.given.to).toEqual(ref(1, 0, 2));
    // the token on P1's original 5 did not move
    expect(s.infoTokens).toEqual([{ at: ref(1, 0, 1), value: 5 }]);
  });

  it('R-eq-wireSwap cut wires slide with their stand and keep their cut state', () => {
    const s0 = table({ stands: [[['2', '4*', '9'], ['y3', '8']], P1] });
    const s = doSwap(s0, 0, [0, 2], 1, ref(1, 0, 0)); // P0 gives 9, P1 gives 1
    expect(codes(s, 0, 0)).toEqual(['1', '2', '4']);
    expect(s.players[0].stands[0].cut).toEqual([false, false, true]);
    expect(codes(s, 1, 0)).toEqual(['5', '7', '9']);
    expect(s.players[1].stands[0].cut).toEqual([false, false, false]);
  });

  it('R-eq-wireSwap tokens and tags follow their wires; those on the traded wires or no longer adjacent are removed', () => {
    const tokens: InfoToken[] = [
      { at: ref(0, 0, 0), value: 2 }, // on the given wire → removed
      { at: ref(0, 0, 1), value: 5 }, // 5 slides from slot 1 to 0
      { at: ref(0, 0, 3), value: 9 }, // stays
      { at: ref(1, 0, 2), value: 7 }, // on the received wire → removed
      { at: ref(1, 0, 1), value: 5 }, // 5 slides from slot 1 to 2
      { at: ref(1, 1, 0), value: 8 }, // other stand, untouched
    ];
    const labels: WireLabel[] = [
      { kind: 'notEqual', player: 0, stand: 0, slot: 0 }, // 2|5: covers the given wire → removed
      { kind: 'equal', player: 0, stand: 0, slot: 1 }, // 5|5 → moves to slot 0
      { kind: 'notEqual', player: 0, stand: 0, slot: 2 }, // 5|9: 7 lands between them → removed
      { kind: 'notEqual', player: 1, stand: 0, slot: 0 }, // 1|5: 2 lands between them → removed
      { kind: 'notEqual', player: 1, stand: 1, slot: 0 }, // 8|10: other stand, untouched
    ];
    const s0 = table({ stands: [[['2', '5', '5', '9'], ['y3', '8']], P1], infoTokens: tokens, labels });
    const s = doSwap(s0, 0, [0, 0], 1, ref(1, 0, 2)); // P0 gives 2, P1 gives 7
    expect(codes(s, 0, 0)).toEqual(['5', '5', '7', '9']);
    expect(codes(s, 1, 0)).toEqual(['1', '2', '5']);
    expect(sortJson(s.infoTokens)).toEqual(
      sortJson([
        { at: ref(0, 0, 0), value: 5 },
        { at: ref(0, 0, 3), value: 9 },
        { at: ref(1, 0, 2), value: 5 },
        { at: ref(1, 1, 0), value: 8 },
      ]),
    );
    expect(sortJson(s.labels ?? [])).toEqual(
      sortJson([
        { kind: 'equal', player: 0, stand: 0, slot: 0 },
        { kind: 'notEqual', player: 1, stand: 1, slot: 0 },
      ]),
    );
  });

  it('R-eq-wireSwap does not end anyone\'s turn; the card is spent', () => {
    const s = doSwap(table({ turn: 7 }), 0, [0, 1], 1, ref(1, 1, 0));
    expect(s.current).toBe(0);
    expect(s.turn).toBe(7);
    expect(s.pending).toBeNull();
    expect(s.equipment![0].used).toBe(true);
    // P0 is still to act (it now holds the received 8)
    expect(act(s, dual(0, [ref(1, 0, 0)], 8)).current).toBe(1);
  });

  it('R-eq-wireSwap off-turn: a teammate may start a swap with the current player, who then still acts', () => {
    const s = doSwap(table({ turn: 2 }), 1, [0, 0], 0, ref(0, 0, 2)); // P1 gives 1, P0 gives 9
    expect(codes(s, 0, 0)).toEqual(['1', '2', '5']);
    expect(codes(s, 1, 0)).toEqual(['5', '7', '9']);
    expect(s.current).toBe(0);
    expect(s.turn).toBe(2);
  });
});

describe('R-eq-wireSwap privacy', () => {
  it('R-visibility the log records positions only, never colors or values', () => {
    const s = doSwap(table(), 0, [0, 1], 1, ref(1, 1, 0));
    const e = swapEntry(s);
    const json = JSON.stringify(e);
    expect(json).not.toMatch(/"color"|"sort"|"value"|"wire"/);
  });

  it('R-visibility after the swap the giver no longer sees the wire they gave; each sees their new wire', () => {
    const s = doSwap(table(), 0, [0, 1], 1, ref(1, 1, 0)); // given 5 now at (1,1,0); received 8 at (0,0,1)
    const v0 = projectView(s, 0);
    expect(v0.seats[1].stands[1][0]).toEqual({ cut: false, wire: null });
    expect(v0.seats[0].stands[0][1]).toEqual({ cut: false, wire: parseWire('8').wire });
    const v1 = projectView(s, 1);
    expect(v1.seats[0].stands[0][1]).toEqual({ cut: false, wire: null });
    expect(v1.seats[1].stands[1][0]).toEqual({ cut: false, wire: parseWire('5').wire });
    for (const v of [v0, v1]) expect(JSON.stringify(v)).not.toMatch(/"seed"|"rng"|"setAside"/);
  });

  it('R-visibility a third player learns nothing about the traded wires (3p)', () => {
    const s0 = buildState({
      stands: [[['2', '5', '9'], ['8']], [['1', '5', '7']], [['3', '6']]],
      equipment: ['wireSwap'],
      unlock: [2],
    });
    const s = doSwap(s0, 0, [0, 1], 1, ref(1, 0, 2));
    const v2 = projectView(s, 2);
    for (const seat of [0, 1]) for (const st of v2.seats[seat].stands) for (const slot of st) if (!slot.cut) expect(slot.wire).toBeNull();
  });
});
