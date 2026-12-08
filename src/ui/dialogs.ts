import type { PlayerView, WireRef } from '../engine/types';
import { h } from './dom';
import { posLabel, seatName, valueLabel, wireText } from './rules';
import type { TableHandlers } from './state';
import { wireFace } from './wire';

function optionButton(view: PlayerView, ref: WireRef, i: number, verb: string, handlers: TableHandlers, busy: boolean): HTMLElement {
  const wire = view.seats[ref.player]?.stands[ref.stand]?.[ref.slot]?.wire ?? null;
  return h(
    'button',
    {
      type: 'button',
      class: 'btn choice',
      testid: `choose-${i}`,
      disabled: busy,
      'aria-label': `${verb} your wire ${posLabel(ref)}${wire ? ` (${wireText(wire)})` : ''}`,
      onclick: () => handlers.choose(i),
    },
    wire ? h('span', { class: `wire mini w-${wire.color}`, 'aria-hidden': 'true' }, h('span', { class: 'w-face' }, wireFace(wire))) : null,
    h('span', { class: 'choice-text' }, h('strong', { text: `${verb} ${posLabel(ref)}` })),
  );
}

/**
 * Modal shown ONLY to pending.chooser for scanner results (scannerCut / scannerInfo):
 * pick which matching wire is cut, or which wire gets the info token.
 * Wire Swap (swapGive) uses the non-modal renderSwapPanel instead.
 */
export function renderPendingDialog(view: PlayerView, handlers: TableHandlers, busy: boolean): HTMLElement | null {
  const p = view.pending;
  if (!p || p.chooser !== view.me || view.phase === 'over' || p.kind === 'swapGive' || p.kind === 'ownCut') return null;
  const actor = seatName(view, p.actor);
  const isCut = p.kind === 'scannerCut';
  const value = p.value2 !== undefined ? `${valueLabel(p.value)} or ${valueLabel(p.value2)}` : valueLabel(p.value);
  const n = p.options.length;
  const title = isCut ? `${n === 2 ? 'Both' : `${n}`} wires match!` : 'No wire matches';
  const body = isCut
    ? `${actor} scanned your wires naming ${value}, and ${n === 2 ? 'both' : `${n} of them`} match. Choose which one to cut.`
    : `${actor} scanned your wires naming ${value}, and none of them match. Choose which one gets the info token (it will show that wire's true value).`;

  return h(
    'div',
    { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pending-title', 'aria-describedby': 'pending-body', testid: 'pending-dialog', 'data-kind': p.kind },
    h(
      'div',
      { class: 'dialog' },
      h('p', { class: 'dialog-kicker', text: 'Scanner result' }),
      h('h2', { id: 'pending-title', text: title }),
      h('p', { id: 'pending-body', text: body }),
      h('div', { class: 'choice-row' }, p.options.map((ref, i) => optionButton(view, ref, i, isCut ? 'Cut' : 'Put token on', handlers, busy))),
    ),
  );
}

/**
 * Non-modal prompts on my own wires (Wire Swap "give", and R-reveal-choice "ownCut"):
 * the chooser may click a highlighted wire on their stand or a button here.
 */
export function renderSwapPanel(view: PlayerView, handlers: TableHandlers, busy: boolean): HTMLElement | null {
  const p = view.pending;
  if (!p || p.chooser !== view.me || view.phase === 'over') return null;
  if (p.kind === 'ownCut') {
    const v = valueLabel(p.value);
    return h(
      'div',
      { class: 'swap-panel reveal-panel', role: 'group', 'aria-labelledby': 'reveal-title', testid: 'pending-dialog', 'data-kind': 'ownCut' },
      h('p', { class: 'dialog-kicker', text: 'Correct!' }),
      h('h2', { id: 'reveal-title', text: `Choose which of your ${p.value === 'yellow' ? 'yellow wires' : `${v}s`} to reveal` }),
      h('p', {
        text: 'Click one of the highlighted wires on your stand, or a button below. The position you reveal tells your teammate something about your other wires.',
      }),
      h(
        'div',
        { class: 'choice-row choice-row-wrap' },
        p.options.map((ref, i) =>
          h(
            'button',
            {
              type: 'button',
              class: 'btn choice',
              testid: `choose-${i}`,
              disabled: busy,
              'aria-label': `Reveal your wire ${posLabel(ref)}`,
              onclick: () => handlers.choose(i),
            },
            h('strong', { text: posLabel(ref) }),
          ),
        ),
      ),
    );
  }
  if (p.kind !== 'swapGive') return null;
  return h(
    'div',
    { class: 'swap-panel', role: 'group', 'aria-labelledby': 'swap-title', testid: 'pending-dialog', 'data-kind': 'swapGive' },
    h('p', { class: 'dialog-kicker', text: 'Wire Swap' }),
    h('h2', { id: 'swap-title', text: `${seatName(view, p.actor)} wants to swap` }),
    h('p', { text: 'Pick one of your uncut wires to give: click it on your stand, or use a button below. You will receive one of their wires.' }),
    h('div', { class: 'choice-row choice-row-wrap' }, p.options.map((ref, i) => optionButton(view, ref, i, 'Give', handlers, busy))),
  );
}

export function renderToast(message: string, handlers: TableHandlers): HTMLElement {
  return h(
    'div',
    { class: 'toast', role: 'alert', testid: 'toast' },
    h('span', { text: message }),
    h('button', {
      type: 'button',
      class: 'toast-close',
      testid: 'toast-close',
      'aria-label': 'Dismiss message',
      onclick: () => handlers.dismissToast(),
      text: '×',
    }),
  );
}
