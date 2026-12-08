import { describe, expect, it } from 'vitest';
import { applyAction, createGame, intentToAction, legalIntents } from '../../src/engine/game';
import { PRESETS, type Intent, type PlayerId } from '../../src/engine/types';
import { playAIGame } from './sim';

const SEEDS = 200;

describe('AI vs AI simulation (both seats decideAI)', () => {
  for (const preset of PRESETS) {
    it(`${preset.id}: ${SEEDS} games all end in a win or a loss with only legal intents`, () => {
      const tally = { win: 0, red: 0, detonator: 0 };
      for (let seed = 1; seed <= SEEDS; seed++) {
        const end = playAIGame(seed, preset.setup, {
          onStep: ({ after }) => {
            // Invariants after every action.
            expect(after.mistakes).toBeLessThanOrEqual(2);
            if (after.phase !== 'over') {
              const actor = (after.pending ? after.pending.chooser : after.current) as PlayerId;
              expect(legalIntents(after, actor).length).toBeGreaterThan(0);
            }
          },
        });
        expect(end.phase).toBe('over');
        const o = end.outcome!;
        if (o.result === 'win') {
          tally.win++;
          expect(end.players.every((p) => p.stands.every((s) => s.cut.every(Boolean)))).toBe(true);
        } else tally[o.reason]++;
        expect(end.log.at(-1)).toEqual({ type: 'end', turn: end.turn, outcome: o });
      }
      const rate = tally.win / SEEDS;
      process.stderr.write(`[sim] ${preset.id}: win ${(rate * 100).toFixed(1)}% (red ${tally.red}, detonator ${tally.detonator})\n`);
      // Regression floor for the AI's strength (observed: training ~99%, others ~88–94%).
      expect(rate).toBeGreaterThan(preset.id === 'training' ? 0.9 : 0.75);
    });
  }

  it('also plays complete 3–5 player games legally', () => {
    for (const players of [3, 4, 5]) {
      for (const preset of PRESETS) {
        for (let seed = 1; seed <= 3; seed++) {
          const end = playAIGame(seed, preset.setup, { players });
          expect(end.phase).toBe('over');
        }
      }
    }
  }, 30000);

  it('is deterministic: replaying the recorded intents from the same deal gives the same game', () => {
    const preset = PRESETS[1];
    const steps: { player: PlayerId; intent: Intent }[] = [];
    const a = playAIGame(9, preset.setup, { onStep: ({ player, intent }) => steps.push({ player, intent }) });
    expect(playAIGame(9, preset.setup)).toEqual(a);
    let s = createGame({ seed: 9, names: ['P0', 'P1'], setup: preset.setup });
    for (const { player, intent } of steps) {
      const res = applyAction(s, intentToAction(intent, player));
      if (!res.ok) throw new Error(res.error);
      s = res.state;
    }
    expect(s).toEqual(a);
  });
});
