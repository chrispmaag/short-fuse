import { describe, expect, it } from 'vitest';
import { logSentence, outcomeTitle, turnText } from '../../src/ui/format';
import type { PendingChoice } from '../../src/engine/types';
import { makeBobView, makeSetupView, makeView } from './fixtures';

describe('log sentences', () => {
  it('describes every entry in plain English from my point of view', () => {
    const v = makeView();
    const lines = v.log.map((e) => logSentence(v, e));
    expect(lines[0]).toBe('You placed an info token on your wire A3: it is a 2.');
    expect(lines[1]).toBe('Bob placed an info token on their wire A1: it is a 1.');
    expect(lines[2]).toBe("You named 2 on Bob's wire B2: wrong. Detonator 1/2. Info token: B2 is a 3.");
    expect(lines[3]).toBe("Bob named 4 on your wire B2: correct! Two 4s cut, revealing Bob's B5.");
  });

  it('uses names from the other seat', () => {
    const v = makeBobView();
    expect(logSentence(v, v.log[2])).toBe("Ada named 2 on your wire B2: wrong. Detonator 1/2. Info token: B2 is a 3.");
  });

  it('scanner, solo, reveal, red and end entries', () => {
    const v = makeView();
    expect(
      logSentence(v, {
        type: 'dualCut', turn: 4, player: 0, value: 'yellow', success: true, mistakes: 1,
        targets: [{ player: 1, stand: 0, slot: 1 }, { player: 1, stand: 1, slot: 2 }],
        cutTarget: { player: 1, stand: 1, slot: 2 }, cutOwn: { player: 0, stand: 0, slot: 3 },
      }),
    ).toBe("You used the Dual Scanner on Bob's wires A2 and B3, naming yellow: correct on B3! Two yellow wires cut, revealing your A4.");
    expect(logSentence(v, { type: 'dualCut', turn: 4, player: 0, value: 3, success: false, red: true, mistakes: 1, targets: [{ player: 1, stand: 1, slot: 3 }] })).toContain('RED');
    expect(logSentence(v, { type: 'soloCut', turn: 4, player: 1, value: 4, wires: [{ player: 1, stand: 0, slot: 0 }, { player: 1, stand: 0, slot: 1 }] })).toBe('Bob solo-cut both 4s.');
    expect(logSentence(v, { type: 'revealReds', turn: 4, player: 0, wires: [{ player: 0, stand: 0, slot: 0 }] })).toBe('You revealed 1 red wire.');
    expect(logSentence(v, { type: 'end', turn: 5, outcome: { result: 'win' } })).toBe('Bomb defused!');
  });
});

describe('turn text', () => {
  it('covers setup, play, pending and over', () => {
    expect(turnText(makeSetupView())).toBe('Setup: place your info token');
    expect(turnText(makeSetupView({ current: 1 }))).toBe('Setup: waiting for Bob…');
    expect(turnText(makeView())).toBe('Your turn');
    expect(turnText(makeView({ current: 1 }))).toBe("Bob's turn…");
    const pending: PendingChoice = { kind: 'scannerCut', chooser: 1, actor: 0, value: 1, options: [{ player: 1, stand: 0, slot: 0 }, { player: 1, stand: 0, slot: 1 }] };
    expect(turnText(makeView({ pending }))).toBe('Waiting for Bob to choose…');
    expect(turnText(makeBobView({ pending }))).toBe('Your decision: answer the scanner');
    expect(outcomeTitle({ result: 'lose', reason: 'detonator' })).toContain('detonator');
  });
});
