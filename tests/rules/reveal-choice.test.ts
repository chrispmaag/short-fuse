import { describe, it, expect } from 'vitest';
import { legalIntents } from '../../src/engine/game';
import { projectView } from '../../src/engine/view';
import { decideAI } from '../../src/engine/ai';
import { EQUIPMENT } from '../../src/engine/types';
import type { GameState, LogEntry, PlayerId } from '../../src/engine/types';
import {
  act,
  buildState,
  choose,
  cutCount,
  detect,
  dual,
  expectError,
  isCut,
  mulberry32,
  ref,
  reveal,
  solo,
  useEq,
  withPlayer,
} from './helpers';
import type { Fixture } from './helpers';

/**
 * 2p table, captain 0 to act.
 *   P0: s0 [2 5 5]   s1 [5 8 8]    — three 5s, two 8s, one 2
 *   P1: s0 [1 5 7]   s1 [8 10]
 */
const P0 = [['2', '5', '5'], ['5', '8', '8']];
const P1 = [['1', '5', '7'], ['8', '10']];
const table = (over: Partial<Fixture> = {}): GameState => buildState({ stands: [P0, P1], ...over });
const withCards = (cards: string[], p1 = P1, over: Partial<Fixture> = {}) =>
  buildState({
    stands: [P0, p1],
    equipment: cards,
    unlock: cards.map((c) => EQUIPMENT.find((e) => e.id === c)!.value),
    ...over,
  });

function lastCut(s: GameState): Extract<LogEntry, { type: 'dualCut' }> {
  const e = [...s.log].reverse().find((x) => x.type === 'dualCut');
  if (!e) throw new Error('no dualCut entry');
  return e as Extract<LogEntry, { type: 'dualCut' }>;
}
const own5 = [ref(0, 0, 1), ref(0, 0, 2), ref(0, 1, 0)];

describe('R-reveal-choice when the prompt appears', () => {
  it('R-reveal-choice two or more uncut matching wires: the actor is asked which to reveal (target already cut)', () => {
    const s = act(table({ turn: 3 }), dual(0, [ref(1, 0, 1)], 5));
    expect(s.pending).toEqual({ kind: 'ownCut', chooser: 0, actor: 0, options: own5, value: 5 });
    expect(isCut(s, ref(1, 0, 1))).toBe(true);
    for (const r of own5) expect(isCut(s, r)).toBe(false);
    expect(s.current).toBe(0);
    expect(s.turn).toBe(3);
    expect(s.phase).toBe('play');
  });

  it('R-reveal-choice options are the actor\'s uncut wires of the matched value, in stand/slot order (cut ones excluded)', () => {
    const s = act(
      buildState({ stands: [[['2', '5*', '5'], ['5', '8']], P1] }),
      dual(0, [ref(1, 0, 1)], 5),
    );
    expect(s.pending?.options).toEqual([ref(0, 0, 2), ref(0, 1, 0)]);
  });

  it('R-reveal-choice exactly one uncut matching wire: cut automatically, no prompt', () => {
    const t = act(buildState({ stands: [[['2', '5*', '5'], ['8']], P1] }), dual(0, [ref(1, 0, 1)], 5));
    expect(t.pending).toBeNull();
    expect(isCut(t, ref(0, 0, 2))).toBe(true);
    expect(lastCut(t).cutOwn).toEqual(ref(0, 0, 2));
    expect(t.current).toBe(1);
  });

  it('R-reveal-choice a valid `own` skips the prompt', () => {
    const s = act(table(), dual(0, [ref(1, 0, 1)], 5, { stand: 1, slot: 0 }));
    expect(s.pending).toBeNull();
    expect(isCut(s, ref(0, 1, 0))).toBe(true);
    expect(isCut(s, ref(0, 0, 1))).toBe(false);
    expect(s.current).toBe(1);
  });

  it('R-reveal-choice an `own` of another value is ignored: the prompt appears', () => {
    const s = act(table(), dual(0, [ref(1, 0, 1)], 5, { stand: 1, slot: 1 })); // an 8
    expect(isCut(s, ref(0, 1, 1))).toBe(false);
    expect(s.pending).toMatchObject({ kind: 'ownCut', chooser: 0, value: 5 });
  });

  it('R-reveal-choice a miss never prompts', () => {
    const s = act(table(), dual(0, [ref(1, 0, 0)], 5));
    expect(s.pending).toBeNull();
    expect(s.mistakes).toBe(1);
  });
});

describe('R-reveal-choice resolving the prompt', () => {
  it('R-reveal-choice choose cuts the chosen wire, logs cutOwn, then the turn passes', () => {
    const p = act(table({ turn: 3 }), dual(0, [ref(1, 0, 1)], 5));
    const s = act(p, choose(0, 2));
    expect(isCut(s, ref(0, 1, 0))).toBe(true);
    expect(isCut(s, ref(0, 0, 1))).toBe(false);
    expect(isCut(s, ref(0, 0, 2))).toBe(false);
    expect(lastCut(s)).toMatchObject({ success: true, cutTarget: ref(1, 0, 1), cutOwn: ref(0, 1, 0) });
    expect(s.pending).toBeNull();
    expect(s.current).toBe(1);
    expect(s.turn).toBe(4);
  });

  it('R-reveal-choice only the actor may choose; everything else waits', () => {
    const p = act(withCards(['fuseRewind'], P1, { mistakes: 1 }), dual(0, [ref(1, 0, 1)], 5));
    expectError(p, choose(1, 0), 'NOT_YOUR_TURN');
    expectError(p, dual(0, [ref(1, 1, 0)], 8), 'PENDING_CHOICE');
    expectError(p, solo(0, 2), 'PENDING_CHOICE');
    expectError(p, reveal(0), 'PENDING_CHOICE');
    expectError(p, useEq(1, { id: 'fuseRewind' }), 'PENDING_CHOICE');
    expectError(p, choose(0, 3), 'BAD_REF');
  });

  it('R-legal during the prompt the actor has one choose per option, the teammate nothing', () => {
    const p = act(table(), dual(0, [ref(1, 0, 1)], 5));
    const mine = legalIntents(p, 0);
    expect(mine).toHaveLength(3);
    expect(mine).toEqual(expect.arrayContaining([0, 1, 2].map((option) => ({ type: 'choose', option }))));
    expect(legalIntents(p, 1)).toEqual([]);
  });

  it('R-reveal-choice 3 players: after the choice the turn passes clockwise from the actor', () => {
    let s = buildState({ stands: [[['5', '5'], ['9']], [['1', '2']], [['5', '9']]] });
    s = act(s, dual(0, [ref(2, 0, 0)], 5));
    expect(s.pending?.kind).toBe('ownCut');
    s = act(s, choose(0, 1));
    expect(s.current).toBe(1);
  });

  it('R-reveal-choice the Shock Absorber stays active until the choice is made and the turn passes', () => {
    let s = act(withCards(['shockAbsorber']), useEq(0, { id: 'shockAbsorber' }));
    s = act(s, dual(0, [ref(1, 0, 1)], 5));
    expect(s.pending?.kind).toBe('ownCut');
    expect(s.stabilized).toBe(true);
    s = act(s, choose(0, 0));
    expect(s.stabilized ?? false).toBe(false);
    expect(s.current).toBe(1);
  });

  it('R-end the win check happens after the reveal choice (never before)', () => {
    const before = buildState({ stands: [[['5', '5'], ['5*']], [['5'], ['5*']]] });
    const p = act(before, dual(0, [ref(1, 0, 0)], 5));
    expect(p.phase).toBe('play');
    expect(p.log.some((e) => e.type === 'end')).toBe(false);
    const s = act(p, choose(0, 0));
    // one 5 of P0 remains: still playing, and the turn goes back to P0 (P1 is empty)
    expect(s.phase).toBe('play');
    expect(s.current).toBe(0);
    expect(cutCount(s)).toBe(cutCount(before) + 2);
  });
});

describe('R-reveal-choice with detectors and the probe', () => {
  it('R-reveal-choice after a scannerCut choice: the teammate picks the target, then the actor picks their wire', () => {
    // one scanner match (1,0,1): straight to the reveal prompt
    const s1 = act(table(), dual(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    expect(s1.pending).toMatchObject({ kind: 'ownCut', value: 5 });
    const both = buildState({ stands: [P0, [['1', '5', '5'], ['8']]] });
    let s = act(both, dual(0, [ref(1, 0, 1), ref(1, 0, 2)], 5));
    expect(s.pending).toMatchObject({ kind: 'scannerCut', chooser: 1 });
    s = act(s, choose(1, 0));
    expect(isCut(s, ref(1, 0, 1))).toBe(true);
    expect(s.pending).toMatchObject({ kind: 'ownCut', chooser: 0, actor: 0, value: 5, options: own5 });
    s = act(s, choose(0, 1));
    expect(isCut(s, ref(0, 0, 2))).toBe(true);
    expect(s.current).toBe(1);
  });

  it('R-reveal-choice with the probe, M is the matched value (here the second value, 8)', () => {
    const s = act(withCards(['eitherOrProbe']), detect(0, [ref(1, 1, 0)], 2, { value2: 8 }));
    expect(s.pending).toEqual({ kind: 'ownCut', chooser: 0, actor: 0, options: [ref(0, 1, 1), ref(0, 1, 2)], value: 8 });
    const done = act(s, choose(0, 1));
    expect(isCut(done, ref(0, 1, 2))).toBe(true);
    expect(isCut(done, ref(0, 0, 0))).toBe(false);
  });

  it('R-reveal-choice with the probe and a single wire of M: automatic', () => {
    const p1 = [['1', '2', '7'], ['8', '10']];
    const t = act(withCards(['eitherOrProbe'], p1), detect(0, [ref(1, 0, 1)], 8, { value2: 2 }));
    expect(t.pending).toBeNull();
    expect(isCut(t, ref(0, 0, 0))).toBe(true);
  });

  it('R-reveal-choice Triple Scanner one match then the reveal prompt; `own` given up front skips it', () => {
    const T3 = [ref(1, 0, 0), ref(1, 0, 1), ref(1, 0, 2)];
    const s = act(withCards(['tripleScanner']), detect(0, T3, 5, { detector: 'triple' }));
    expect(s.pending).toMatchObject({ kind: 'ownCut', value: 5 });
    const t = act(withCards(['tripleScanner']), detect(0, T3, 5, { detector: 'triple', own: { stand: 0, slot: 2 } }));
    expect(t.pending).toBeNull();
    expect(isCut(t, ref(0, 0, 2))).toBe(true);
  });
});

describe('R-visibility the reveal prompt is private', () => {
  it('R-visibility other seats see the ownCut choice with options []; the actor sees the options', () => {
    const p = act(table(), dual(0, [ref(1, 0, 1)], 5));
    const v1 = projectView(p, 1);
    expect(v1.pending).toMatchObject({ kind: 'ownCut', chooser: 0, actor: 0 });
    expect(v1.pending!.options).toEqual([]);
    expect(projectView(p, 0).pending!.options).toEqual(own5);
  });

  it('R-visibility 3 players: neither teammate sees the candidates', () => {
    const p = act(buildState({ stands: [[['5', '5'], ['9']], [['1', '2']], [['5', '9']]] }), dual(0, [ref(2, 0, 0)], 5));
    for (const q of [1, 2] as PlayerId[]) expect(projectView(p, q).pending!.options).toEqual([]);
  });
});

describe('R-ai the AI answers its reveal prompt', () => {
  it('R-ai returns a legal choose for an ownCut addressed to it; the teammate\'s AI returns nothing', () => {
    const p = act(table(), dual(0, [ref(1, 0, 1)], 5));
    const intent = decideAI(projectView(p, 0), mulberry32(3));
    expect(intent?.type).toBe('choose');
    const r = act(p, withPlayer(intent!, 0));
    expect(r.pending).toBeNull();
    expect(decideAI(projectView(p, 1), mulberry32(3))).toBeNull();
  });
});
