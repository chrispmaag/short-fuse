/** The dual-cut builder: readiness and the Intent it produces. */
import type { CutValue, Intent, PlayerView } from '../engine/types';
import { heldValues, sameRef, uncutOnStand } from './rules';
import { targetsNeeded, type UiState } from './state';

/** Values offered in the picker: what I hold, minus yellow for Triple Scanner / Stand Sweep. */
export function pickerValues(view: PlayerView, ui: UiState): CutValue[] {
  const held = heldValues(view);
  return ui.detector === 'triple' || ui.detector === 'sweep' ? held.filter((v) => v !== 'yellow') : held;
}

/** Second-value options for the Either-Or Probe. */
export function value2Options(view: PlayerView, ui: UiState): CutValue[] {
  return pickerValues(view, ui).filter((v) => v !== ui.value);
}

/** Sweep targets must be exactly every uncut wire of one stand. */
export function sweepComplete(view: PlayerView, ui: UiState): boolean {
  if (ui.targets.length === 0) return false;
  const t = ui.targets[0];
  const all = uncutOnStand(view, t.player, t.stand);
  return all.length === ui.targets.length && all.every((r) => ui.targets.some((x) => sameRef(x, r)));
}

export function targetsComplete(view: PlayerView, ui: UiState): boolean {
  if (ui.targets.some((t) => t.player !== ui.targets[0].player || t.player === view.me)) return false;
  if (ui.detector === 'sweep') return sweepComplete(view, ui);
  return ui.targets.length === targetsNeeded(ui.detector);
}

export function cutReady(view: PlayerView, ui: UiState): boolean {
  if (ui.busy || !targetsComplete(view, ui) || ui.value === null) return false;
  const allowed = pickerValues(view, ui);
  if (!allowed.includes(ui.value)) return false;
  if (ui.probe) return ui.value2 !== null && ui.value2 !== ui.value && allowed.includes(ui.value2);
  return true;
}

export function buildCutIntent(view: PlayerView, ui: UiState): Intent | null {
  if (!cutReady(view, ui) || ui.value === null) return null;
  const intent: Intent = { type: 'dualCut', targets: ui.targets.map((t) => ({ ...t })), value: ui.value };
  if (ui.detector) intent.detector = ui.detector;
  if (ui.probe && ui.value2 !== null) intent.value2 = ui.value2;
  // No `own`: on a hit the engine asks me which matching wire to reveal (R-reveal-choice).
  return intent;
}
