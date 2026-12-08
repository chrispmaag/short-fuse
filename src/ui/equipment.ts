/** Equipment cards: availability derived from the view, the card row and the "use a card" panel. */
import { EQUIPMENT, type EquipmentCard, type EquipmentDef, type EquipmentId, type PlayerId, type PlayerView } from '../engine/types';
import { h } from './dom';
import { heldValues, isMyPlayTurn, labelPairs, myUncut, posLabel, seatName, teammateOf } from './rules';
import type { TableHandlers, UiState } from './state';

export type ViewCard = EquipmentCard & { unlocked: boolean };
export type EquipState = 'locked' | 'ready' | 'used';

/** Cards used through the dual-cut builder rather than a useEquipment intent. */
export const CUT_CARDS: readonly EquipmentId[] = ['tripleScanner', 'standSweep', 'eitherOrProbe'];

export function equipDef(id: EquipmentId): EquipmentDef {
  return EQUIPMENT.find((e) => e.id === id) ?? { id, value: 0, name: id, timing: 'anytime', text: '' };
}

export function equipState(card: ViewCard): EquipState {
  return card.used ? 'used' : card.unlocked ? 'ready' : 'locked';
}

export function viewCard(view: PlayerView, id: EquipmentId): ViewCard | undefined {
  return (view.equipment ?? []).find((c) => c.id === id);
}

/** Seats whose Dual Scanner is spent (Recharge targets). */
export function rechargeableSeats(view: PlayerView): PlayerId[] {
  return view.seats.filter((s) => s.scannerUsed).map((s) => s.id);
}

/** Other seats that still hold uncut wires (Hand Off / Wire Swap targets). */
export function otherLiveSeats(view: PlayerView): PlayerId[] {
  return view.seats.filter((s) => s.id !== view.me && s.remaining > 0).map((s) => s.id);
}

const TIMING_TEXT: Record<EquipmentDef['timing'], string> = {
  anytime: 'Any time (even on a teammate’s turn)',
  yourTurn: 'On your turn',
  startOfTurn: 'At the start of your turn',
};

export function timingText(def: EquipmentDef): string {
  return TIMING_TEXT[def.timing];
}

/**
 * Why a card can't be used by me right now, or null if it can.
 * Mirrors R-equipment / R-detectors / card specifics; the engine stays the authority.
 */
export function equipBlock(view: PlayerView, card: ViewCard): string | null {
  const def = equipDef(card.id);
  if (card.used) return 'Used';
  if (!card.unlocked) return `Locked: cut two ${card.value}s`;
  if (view.phase !== 'play' || view.pending || view.outcome) return 'Not now';
  if (def.timing !== 'anytime' && view.current !== view.me) return 'Your turn only';
  const held = heldValues(view);
  switch (card.id) {
    case 'fuseRewind':
      return view.mistakes >= 1 ? null : 'No mistakes to undo';
    case 'recharge':
      return rechargeableSeats(view).length ? null : 'No scanner is spent';
    case 'markerPen':
      return myUncut(view).some((w) => w.wire.color === 'blue') ? null : 'No blue wire left';
    case 'matchTag':
      return labelPairs(view, 'equal').length ? null : 'No matching pair';
    case 'mismatchTag':
      return labelPairs(view, 'notEqual').length ? null : 'No differing pair';
    case 'wireSwap':
      return myUncut(view).length && otherLiveSeats(view).length ? null : 'Nothing to swap';
    case 'handOff':
      return otherLiveSeats(view).length ? null : 'No one to hand off to';
    case 'shockAbsorber':
      return view.stabilized ? 'Already active' : null;
    case 'tripleScanner': {
      const mate = view.seats[teammateOf(view)];
      const live = mate ? mate.remaining : 0;
      return live >= 3 && held.some((v) => v !== 'yellow') ? null : 'Not enough wires';
    }
    case 'standSweep':
      return held.some((v) => v !== 'yellow') ? null : 'Needs a blue value';
    case 'eitherOrProbe':
      return held.length >= 2 ? null : 'Needs two values';
    case 'teamPing':
      return null;
  }
}

export function equipUsable(view: PlayerView, id: EquipmentId): boolean {
  const card = viewCard(view, id);
  return !!card && equipBlock(view, card) === null;
}

/** Is a card currently "armed" in the dual-cut builder or the equipment panel? */
function armed(ui: UiState, id: EquipmentId): boolean {
  if (ui.equip?.id === id) return true;
  if (id === 'tripleScanner') return ui.detector === 'triple';
  if (id === 'standSweep') return ui.detector === 'sweep';
  if (id === 'eitherOrProbe') return ui.probe;
  return false;
}

export function renderEquipmentRow(view: PlayerView, ui: UiState, handlers: TableHandlers): HTMLElement {
  const cards = view.equipment ?? [];
  const section = h('section', { class: 'equipment', 'aria-labelledby': 'equip-title' }, h('h2', { id: 'equip-title', class: 'equip-title', text: 'Equipment' }));
  if (cards.length === 0) {
    section.appendChild(h('p', { class: 'muted equip-empty', testid: 'equip-empty', text: 'No equipment this game.' }));
    return section;
  }
  const row = h('ul', { class: 'equip-row', testid: 'equip-row' });
  for (const card of cards) {
    const def = equipDef(card.id);
    const state = equipState(card);
    const block = equipBlock(view, card);
    const on = armed(ui, card.id);
    const textId = `equip-text-${card.id}`;
    row.appendChild(
      h(
        'li',
        {
          class: `equip-card state-${state}${on ? ' is-armed' : ''}`,
          testid: `equip-${card.id}`,
          'data-state': state,
          'data-timing': def.timing,
        },
        h(
          'div',
          { class: 'equip-head' },
          h('span', { class: 'equip-value', title: `Unlocks when two ${card.value}s are cut`, text: card.value }),
          h('strong', { class: 'equip-name', text: def.name }),
          h('span', { class: `equip-state state-${state}`, text: state === 'ready' ? 'Ready' : state === 'used' ? 'Used' : 'Locked' }),
        ),
        h('p', { class: 'equip-timing', text: timingText(def) }),
        h('p', { class: 'equip-text', id: textId, text: def.text }),
        h('button', {
          type: 'button',
          class: `btn btn-small equip-use${on ? ' is-on' : ''}`,
          testid: `equip-use-${card.id}`,
          disabled: ui.busy || (block !== null && !on),
          'aria-pressed': CUT_CARDS.includes(card.id) || on ? (on ? 'true' : 'false') : undefined,
          'aria-describedby': textId,
          'aria-label': `${block && !on ? block : on ? 'Cancel' : 'Use'}: ${def.name}`,
          onclick: () => handlers.equip(card.id),
          text: on ? (CUT_CARDS.includes(card.id) ? 'Armed' : 'Cancel') : (block ?? 'Use'),
        }),
      ),
    );
  }
  section.appendChild(row);
  return section;
}

/** Instructions + extra pickers for the card being used (non-cut cards). */
export function renderEquipPanel(view: PlayerView, ui: UiState, handlers: TableHandlers): HTMLElement | null {
  const mode = ui.equip;
  if (!mode) return null;
  const def = equipDef(mode.id);
  const parts: (HTMLElement | null)[] = [];
  const seatBtn = (p: PlayerId, pressed?: boolean) =>
    h('button', {
      type: 'button',
      class: `btn btn-small seat-pick${pressed ? ' is-on' : ''}`,
      testid: `equip-seat-${p}`,
      'aria-pressed': pressed === undefined ? undefined : pressed ? 'true' : 'false',
      disabled: ui.busy,
      onclick: () => handlers.equipSeat(p),
      text: p === view.me ? `${seatName(view, p)} (you)` : seatName(view, p),
    });
  let hint = '';
  switch (mode.id) {
    case 'markerPen':
      hint = 'Click one of your uncut blue wires to put an info token on it.';
      break;
    case 'matchTag':
      hint = 'Click the LEFT wire of two neighbouring wires of yours that have the same value.';
      break;
    case 'mismatchTag':
      hint = 'Click the LEFT wire of two neighbouring wires of yours that have different values.';
      break;
    case 'recharge':
      hint = 'Choose whose Dual Scanner to recharge (one or two players), then confirm.';
      parts.push(h('div', { class: 'seat-picks' }, rechargeableSeats(view).map((p) => seatBtn(p, mode.seats.includes(p)))));
      parts.push(
        h('button', {
          type: 'button',
          class: 'btn btn-primary btn-small',
          testid: 'equip-confirm',
          disabled: ui.busy || mode.seats.length < 1 || mode.seats.length > 2,
          onclick: () => handlers.equipConfirm(),
          text: 'Recharge',
        }),
      );
      break;
    case 'teamPing': {
      hint = 'Name a number: every stand will report whether it still holds an uncut blue wire of it.';
      const nums = Array.from({ length: view.setup.blueMax }, (_, i) => i + 1);
      parts.push(
        h(
          'div',
          { class: 'picker-values', role: 'group', 'aria-label': 'Number to ping' },
          nums.map((n) => h('button', { type: 'button', class: 'pick', testid: `ping-value-${n}`, disabled: ui.busy, onclick: () => handlers.pingValue(n), text: n })),
        ),
      );
      break;
    }
    case 'handOff':
      hint = 'Choose who goes next. You skip your action.';
      parts.push(h('div', { class: 'seat-picks' }, otherLiveSeats(view).map((p) => seatBtn(p))));
      break;
    case 'wireSwap':
      if (!mode.give) hint = 'Click one of your uncut wires to give away.';
      else {
        hint = `Giving your wire ${posLabel(mode.give)}. Now choose the teammate to swap with:`;
        parts.push(h('div', { class: 'seat-picks' }, otherLiveSeats(view).map((p) => seatBtn(p))));
      }
      break;
    default:
      hint = def.text;
  }
  return h(
    'div',
    { class: 'equip-panel', testid: 'equip-panel', 'data-equip': mode.id, role: 'group', 'aria-label': def.name },
    h('p', { class: 'equip-panel-title' }, h('strong', { text: def.name }), ' · ', h('span', { testid: 'equip-hint', text: hint })),
    parts,
    h('div', { class: 'picker-actions' }, h('button', { type: 'button', class: 'btn btn-ghost btn-small', testid: 'equip-cancel', onclick: () => handlers.equipCancel(), text: 'Cancel' })),
  );
}

/** True when my seat can currently pick detector `d` in the dual-cut builder. */
export function detectorAvailable(view: PlayerView, d: 'scanner' | 'triple' | 'sweep'): boolean {
  if (!isMyPlayTurn(view)) return false;
  if (d === 'scanner') return !view.seats[view.me]?.scannerUsed && heldValues(view).length > 0;
  return equipUsable(view, d === 'triple' ? 'tripleScanner' : 'standSweep');
}
