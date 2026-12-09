import { wireValue, type InfoToken, type Wire, type WireRef } from '../engine/types';
import { h } from './dom';
import { posLabel, valueLabel, wireText } from './rules';

export interface WireTileOptions {
  ref: WireRef;
  /** Owner's name for teammate wires at 3+ player tables ("Dee's wire A3"). */
  owner?: string;
  /** null = face-down (hidden from me). */
  wire: Wire | null;
  cut: boolean;
  mine: boolean;
  /** Shown face-up only because the game is over. */
  revealed?: boolean;
  tokens?: InfoToken[];
  clickable?: boolean;
  selected?: boolean;
  /** Highlighted as one of a pending choice's options. */
  option?: boolean;
  /** Became cut in the latest update: play the cut animation once. */
  justCut?: boolean;
  /** Touched by the other seat's latest turn (soft outline). */
  last?: boolean;
  onClick?: (ref: WireRef) => void;
}

/** Shape/letter cue so yellow and red never rely on color alone. */
export const COLOR_GLYPH: Record<'yellow' | 'red', string> = { yellow: '◆', red: '▲' };
export const COLOR_LETTER: Record<'yellow' | 'red', string> = { yellow: 'Y', red: 'R' };

export function wireAriaLabel(o: Pick<WireTileOptions, 'ref' | 'owner' | 'wire' | 'cut' | 'mine' | 'tokens' | 'selected' | 'revealed' | 'last'>): string {
  const parts = [`${o.mine ? 'Your' : o.owner ? `${o.owner}'s` : 'Teammate'} wire ${posLabel(o.ref)}`];
  if (o.cut) parts.push('cut');
  else if (o.revealed) parts.push('revealed');
  parts.push(o.wire ? wireText(o.wire) : 'hidden');
  for (const t of o.tokens ?? []) parts.push(`info token ${valueLabel(t.value)}`);
  if (o.selected) parts.push('selected');
  if (o.last) parts.push('changed last turn');
  return parts.join(', ');
}

/** Face of a wire (value + cue), also used in dialogs and the final reveal. */
export function wireFace(wire: Wire): HTMLElement[] {
  if (wire.color === 'blue') return [h('span', { class: 'w-val', text: wire.sort })];
  return [
    h('span', { class: 'w-glyph', 'aria-hidden': 'true', text: COLOR_GLYPH[wire.color] }),
    h('span', { class: 'w-val', text: COLOR_LETTER[wire.color] }),
  ];
}

export function renderWireTile(o: WireTileOptions): HTMLButtonElement {
  const cls = ['wire', o.wire ? `w-${o.wire.color}` : 'w-hidden'];
  if (o.cut) cls.push('is-cut');
  if (o.revealed && !o.cut) cls.push('is-revealed');
  if (o.selected) cls.push('is-selected');
  if (o.option) cls.push('is-option');
  if (o.justCut) cls.push('just-cut');
  if (o.clickable) cls.push('is-clickable');
  if (o.last) cls.push('is-lastturn');

  const btn = h('button', {
    type: 'button',
    class: cls.join(' '),
    testid: `wire-${o.ref.player}-${o.ref.stand}-${o.ref.slot}`,
    'data-cut': o.cut ? 'true' : 'false',
    'data-last': o.last ? 'true' : undefined,
    'data-color': o.wire?.color,
    'data-value': o.wire ? valueLabel(wireValue(o.wire)) : undefined,
    'aria-label': wireAriaLabel(o),
    'aria-pressed': o.clickable && !o.mine ? (o.selected ? 'true' : 'false') : undefined,
    disabled: !o.clickable,
  });
  btn.appendChild(h('span', { class: 'w-lead', 'aria-hidden': 'true' }));
  const face = h('span', { class: 'w-face', 'aria-hidden': 'true' });
  if (o.wire) face.append(...wireFace(o.wire));
  btn.appendChild(face);
  if (o.cut) btn.appendChild(h('span', { class: 'w-snip', 'aria-hidden': 'true' }));
  if (o.clickable && o.onClick) {
    const ref = o.ref;
    const cb = o.onClick;
    btn.addEventListener('click', () => cb(ref));
  }
  return btn;
}

export function renderToken(ref: WireRef, token: InfoToken): HTMLElement {
  return h('span', {
    class: `token${token.value === 'yellow' ? ' token-yellow' : ''}`,
    testid: `info-${ref.player}-${ref.stand}-${ref.slot}`,
    'data-value': valueLabel(token.value),
    title: `Info token: ${valueLabel(token.value)}`,
    text: token.value === 'yellow' ? 'Y' : token.value,
  });
}
