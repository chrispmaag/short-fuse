import type { PlayerView } from '../engine/types';
import { h } from './dom';
import { posLabel, seatName, valueLabel, wireText } from './rules';
import type { TableHandlers } from './state';
import { wireFace } from './wire';

/** Modal shown ONLY to pending.chooser: pick which scanned wire is cut / gets the info token. */
export function renderPendingDialog(view: PlayerView, handlers: TableHandlers, busy: boolean): HTMLElement | null {
  const p = view.pending;
  if (!p || p.chooser !== view.me || view.phase === 'over') return null;
  const actor = seatName(view, p.actor);
  const isCut = p.kind === 'scannerCut';
  const value = valueLabel(p.value);
  const title = isCut ? 'Both wires match!' : 'Neither wire matches';
  const body = isCut
    ? `${actor} scanned two of your wires naming ${value}, and both are ${value}. Choose which one to cut.`
    : `${actor} scanned two of your wires naming ${value}, and neither is ${value}. Choose which one gets the info token (it will show that wire's true value).`;

  const options = p.options.map((ref, i) => {
    const slot = view.seats[ref.player]?.stands[ref.stand]?.[ref.slot];
    const wire = slot?.wire ?? null;
    const verb = isCut ? 'Cut' : 'Put token on';
    return h(
      'button',
      {
        type: 'button',
        class: 'btn choice',
        testid: `choose-${i}`,
        disabled: busy,
        'aria-label': `${verb} your wire ${posLabel(ref)}${wire ? ` (${wireText(wire)})` : ''}`,
        onclick: () => handlers.choose(i as 0 | 1),
      },
      wire ? h('span', { class: `wire mini w-${wire.color}`, 'aria-hidden': 'true' }, h('span', { class: 'w-face' }, wireFace(wire))) : null,
      h('span', { class: 'choice-text' }, h('strong', { text: `${verb} ${posLabel(ref)}` })),
    );
  });

  return h(
    'div',
    { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pending-title', 'aria-describedby': 'pending-body', testid: 'pending-dialog' },
    h(
      'div',
      { class: 'dialog' },
      h('p', { class: 'dialog-kicker', text: 'Dual Scanner' }),
      h('h2', { id: 'pending-title', text: title }),
      h('p', { id: 'pending-body', text: body }),
      h('div', { class: 'choice-row' }, options),
    ),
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
