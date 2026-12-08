/** Ruling 20 (R-reveal-choice): after a successful dual cut the actor picks which matching wire to reveal. */
import { describe, expect, it } from 'vitest';
import { decideAI } from '../../src/engine/ai';
import { applyAction, legalIntents } from '../../src/engine/game';
import { makeRng } from '../../src/engine/rng';
import { projectView } from '../../src/engine/view';
import type { Action, GameState, LogEntry, OwnRef, Result } from '../../src/engine/types';
import { makeState, ref } from './fixtures';

function ok(res: Result): GameState {
  if (!res.ok) throw new Error(`expected ok, got ${res.code}: ${res.error}`);
  return res.state;
}
const code = (res: Result): string => (res.ok ? 'OK' : res.code);

/** applyAction must never mutate its input. */
function act(state: GameState, action: Action): GameState {
  const before = JSON.stringify(state);
  const res = applyAction(state, action);
  expect(JSON.stringify(state)).toBe(before);
  return ok(res);
}
const lastCut = (s: GameState) => [...s.log].reverse().find((e) => e.type === 'dualCut') as Extract<LogEntry, { type: 'dualCut' }>;

/** Ann holds three 2s (two stands) and a 5; Bob holds the fourth 2 and a 7. */
const threeTwos = () =>
  makeState({
    hands: [
      [[2, 2, 5], [2]],
      [[2], [7]],
    ],
  });
const cutBobsTwo = (s: GameState, own?: OwnRef) =>
  act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 2, ...(own ? { own } : {}) });

describe('R-reveal-choice (ownCut)', () => {
  it('2+ matching wires and no `own`: the target is cut and the actor is asked', () => {
    const s = cutBobsTwo(threeTwos());
    expect(s.pending).toEqual({ kind: 'ownCut', chooser: 0, actor: 0, options: [ref(0, 0, 0), ref(0, 0, 1), ref(0, 1, 0)], value: 2 });
    expect(s.players[1].stands[0].cut).toEqual([true]);
    expect(s.players[0].stands.map((st) => st.cut)).toEqual([[false, false, false], [false]]);
    expect(s.current).toBe(0);
    expect(s.turn).toBe(1);
    const entry = lastCut(s);
    expect(entry).toMatchObject({ success: true, cutTarget: ref(1, 0, 0) });
    expect(entry.cutOwn).toBeUndefined();

    // Only the actor may choose; nothing else can happen meanwhile.
    expect(legalIntents(s, 0)).toEqual([0, 1, 2].map((option) => ({ type: 'choose', option })));
    expect(legalIntents(s, 1)).toEqual([]);
    expect(code(applyAction(s, { type: 'choose', player: 1, option: 0 }))).toBe('NOT_YOUR_TURN');
    expect(code(applyAction(s, { type: 'choose', player: 0, option: 3 }))).toBe('BAD_REF');
    expect(code(applyAction(s, { type: 'soloCut', player: 0, value: 2 }))).toBe('PENDING_CHOICE');

    const after = act(s, { type: 'choose', player: 0, option: 2 });
    expect(after.pending).toBeNull();
    expect(after.players[0].stands.map((st) => st.cut)).toEqual([[false, false, false], [true]]);
    expect(lastCut(after)).toMatchObject({ success: true, cutTarget: ref(1, 0, 0), cutOwn: ref(0, 1, 0) });
    expect(after.current).toBe(1);
    expect(after.turn).toBe(2);
  });

  it('exactly one matching wire: cut automatically', () => {
    const s = makeState({ hands: [[[2, 5]], [[2], [5]]] });
    const after = act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 2 });
    expect(after.pending).toBeNull();
    expect(after.players[0].stands[0].cut).toEqual([true, false]);
    expect(lastCut(after).cutOwn).toEqual(ref(0, 0, 0));
    expect(after.current).toBe(1);
  });

  it('a valid `own` of the matched value is cut without a prompt', () => {
    const after = cutBobsTwo(threeTwos(), { stand: 0, slot: 1 });
    expect(after.pending).toBeNull();
    expect(after.players[0].stands.map((st) => st.cut)).toEqual([[false, true, false], [false]]);
    expect(lastCut(after).cutOwn).toEqual(ref(0, 0, 1));
    expect(after.current).toBe(1);
  });

  it('an `own` of another value (or already cut) is ignored: the actor is still asked', () => {
    expect(cutBobsTwo(threeTwos(), { stand: 0, slot: 2 }).pending).toMatchObject({ kind: 'ownCut', value: 2 });
    const cutOne = makeState({ hands: [[[2, 2, 5], [2]], [[2], [7]]], cut: [[0, 1, 0]] });
    const s = cutBobsTwo(cutOne, { stand: 1, slot: 0 });
    expect(s.pending).toMatchObject({ kind: 'ownCut', options: [ref(0, 0, 0), ref(0, 0, 1)] });
  });

  it('after a scannerCut choice: the teammate picks the target, then the actor picks the reveal', () => {
    const s = makeState({ hands: [[[3, 3, 9]], [[3, 3, 8]]] });
    const scan = act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], value: 3 });
    expect(scan.pending).toMatchObject({ kind: 'scannerCut', chooser: 1 });
    const chosen = act(scan, { type: 'choose', player: 1, option: 1 });
    expect(chosen.players[1].stands[0].cut).toEqual([false, true, false]);
    expect(chosen.pending).toEqual({ kind: 'ownCut', chooser: 0, actor: 0, options: [ref(0, 0, 0), ref(0, 0, 1)], value: 3 });
    expect(chosen.current).toBe(0);
    const done = act(chosen, { type: 'choose', player: 0, option: 1 });
    expect(done.players[0].stands[0].cut).toEqual([false, true, false]);
    expect(lastCut(done)).toMatchObject({ detector: 'scanner', cutTarget: ref(1, 0, 1), cutOwn: ref(0, 0, 1) });
    expect(done.current).toBe(1);

    // With a valid `own` named up front there is no second prompt.
    const named = act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], value: 3, own: { stand: 0, slot: 1 } });
    const direct = act(named, { type: 'choose', player: 1, option: 0 });
    expect(direct.pending).toBeNull();
    expect(lastCut(direct).cutOwn).toEqual(ref(0, 0, 1));
  });

  it('with the Either-Or Probe the matched value decides the options', () => {
    const s = makeState({ hands: [[[3, 5, 5]], [[5], [8]]], equipment: ['eitherOrProbe'], unlock: [10] });
    const after = act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 3, value2: 5 });
    expect(after.pending).toEqual({ kind: 'ownCut', chooser: 0, actor: 0, options: [ref(0, 0, 1), ref(0, 0, 2)], value: 5 });
    // An `own` of the other named value is ignored too.
    const named3 = act(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0)], value: 3, value2: 5, own: { stand: 0, slot: 0 } });
    expect(named3.pending).toMatchObject({ kind: 'ownCut', value: 5 });
    const done = act(after, { type: 'choose', player: 0, option: 0 });
    expect(done.players[0].stands[0].cut).toEqual([false, true, false]);
    expect(lastCut(done)).toMatchObject({ value2: 5, cutOwn: ref(0, 0, 1) });
  });

  it('the positions are private: other seats see the choice with no options', () => {
    const s = cutBobsTwo(threeTwos());
    expect(projectView(s, 0).pending!.options).toHaveLength(3);
    expect(projectView(s, 1).pending).toEqual({ kind: 'ownCut', chooser: 0, actor: 0, options: [], value: 2 });
    expect(s.pending!.options).toHaveLength(3); // the state itself is untouched
  });

  it('the turn passes after the choice and the win check runs then', () => {
    // Bob's only wire is the target; after the reveal Ann keeps the turn and can solo the last two 2s.
    const s = makeState({ hands: [[[2, 2, 2]], [[2]]] });
    const asked = cutBobsTwo(s);
    expect(asked.phase).toBe('play');
    expect(asked.pending).toMatchObject({ kind: 'ownCut' });
    const chosen = act(asked, { type: 'choose', player: 0, option: 1 });
    expect(chosen.phase).toBe('play');
    expect(chosen.current).toBe(0);
    expect(chosen.turn).toBe(2);
    const end = act(chosen, { type: 'soloCut', player: 0, value: 2 });
    expect(end.phase).toBe('over');
    expect(end.outcome).toEqual({ result: 'win' });
  });

  it('the AI answers an ownCut addressed to it with a legal option, and waits on someone else’s', () => {
    const s = cutBobsTwo(threeTwos());
    const intent = decideAI(projectView(s, 0), makeRng(1));
    expect(intent).toMatchObject({ type: 'choose' });
    expect(applyAction(s, { ...(intent as { type: 'choose'; option: number }), player: 0 }).ok).toBe(true);
    expect(decideAI(projectView(s, 1), makeRng(1))).toBeNull();
  });
});
