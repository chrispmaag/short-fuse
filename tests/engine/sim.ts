/** Shared test helpers: drive complete AI-vs-AI games through the pure engine. */
import { decideAI } from '../../src/engine/ai';
import { applyAction, createGame, intentToAction } from '../../src/engine/game';
import { makeRng } from '../../src/engine/rng';
import { projectView } from '../../src/engine/view';
import type { GameState, Intent, PlayerId, SetupConfig } from '../../src/engine/types';

export interface SimStep {
  player: PlayerId;
  intent: Intent;
  before: GameState;
  after: GameState;
}

export interface SimOptions {
  players?: number;
  captain?: PlayerId;
  /** Called after every applied action (e.g. to assert invariants). */
  onStep?: (step: SimStep) => void;
  maxSteps?: number;
}

/**
 * Plays one full game where every seat is decideAI. Each step exactly one
 * seat may act (the pending chooser, else the current seat); every other seat
 * must return null. Throws on an illegal intent, a stray intent, or a stall.
 */
export function playAIGame(seed: number, setup: SetupConfig, opts: SimOptions = {}): GameState {
  const n = opts.players ?? 2;
  const names = Array.from({ length: n }, (_, i) => `P${i}`);
  let state = createGame({ seed, names, setup, captain: opts.captain });
  const rands = names.map((_, i) => makeRng(seed * 7 + i * 13 + 1));
  const maxSteps = opts.maxSteps ?? 500;
  for (let step = 0; step < maxSteps && state.phase !== 'over'; step++) {
    const actor = state.pending ? state.pending.chooser : state.current;
    for (let p = 0; p < n; p++) {
      if (p === actor) continue;
      const stray = decideAI(projectView(state, p as PlayerId), rands[p]);
      if (stray) throw new Error(`P${p} acted out of turn: ${JSON.stringify(stray)} (seed ${seed})`);
    }
    const intent = decideAI(projectView(state, actor), rands[actor]);
    if (!intent) throw new Error(`P${actor} returned no intent at turn ${state.turn} (seed ${seed})`);
    const res = applyAction(state, intentToAction(intent, actor));
    if (!res.ok) throw new Error(`Illegal AI intent ${JSON.stringify(intent)} by P${actor}: ${res.code} ${res.error} (seed ${seed})`);
    opts.onStep?.({ player: actor, intent, before: state, after: res.state });
    state = res.state;
  }
  if (state.phase !== 'over') throw new Error(`Game did not finish in ${maxSteps} steps (seed ${seed})`);
  return state;
}
