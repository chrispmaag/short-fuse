/** Plain-English text for the log, the turn indicator and the end screen. */
import type { CutValue, LogEntry, Outcome, PlayerId, PlayerView, WireRef } from '../engine/types';
import { posLabel, seatName, valueLabel } from './rules';

/** "You" or the seat's name. */
export function who(view: PlayerView, p: PlayerId): string {
  return p === view.me ? 'You' : seatName(view, p);
}

/** "your" or "Bob's". */
export function whose(view: PlayerView, p: PlayerId): string {
  return p === view.me ? 'your' : `${seatName(view, p)}'s`;
}

function plural(v: CutValue): string {
  return v === 'yellow' ? 'yellow wires' : `${v}s`;
}

function refs(view: PlayerView, list: WireRef[]): string {
  if (list.length === 0) return 'a wire';
  const owner = whose(view, list[0].player);
  const pos = list.map(posLabel);
  return `${owner} wire${pos.length > 1 ? 's' : ''} ${pos.join(' and ')}`;
}

export function outcomeTitle(outcome: Outcome | null): string {
  if (!outcome) return '';
  if (outcome.result === 'win') return 'Bomb defused!';
  return outcome.reason === 'red' ? 'Boom! A red wire was cut.' : 'Boom! The detonator ran out.';
}

export function outcomeDetail(outcome: Outcome | null): string {
  if (!outcome) return '';
  if (outcome.result === 'win') return 'Every wire on every stand is cut. Nice teamwork.';
  return outcome.reason === 'red'
    ? 'Someone pointed at a red wire. Red wires must only ever be revealed by their owner.'
    : 'Too many wrong cuts: the detonator reached its limit.';
}

export function logSentence(view: PlayerView, e: LogEntry): string {
  switch (e.type) {
    case 'setupInfo':
      return `${who(view, e.player)} placed an info token on ${e.player === view.me ? 'your' : 'their'} wire ${posLabel(e.at)}: it is a ${e.value}.`;
    case 'dualCut': {
      const scanner = e.targets.length > 1;
      const head = scanner
        ? `${who(view, e.player)} used the Dual Scanner on ${refs(view, e.targets)}, naming ${valueLabel(e.value)}`
        : `${who(view, e.player)} named ${valueLabel(e.value)} on ${refs(view, e.targets)}`;
      if (e.success) {
        const where = scanner && e.cutTarget ? ` on ${posLabel(e.cutTarget)}` : '';
        return `${head}: correct${where}! Two ${plural(e.value)} cut.`;
      }
      if (e.red) return `${head}: it was RED. The bomb exploded.`;
      const info = e.info ? ` Info token: ${posLabel(e.info.at)} is ${e.info.value === 'yellow' ? 'yellow' : `a ${e.info.value}`}.` : '';
      return `${head}: wrong. Detonator ${e.mistakes}/${view.mistakeLimit}.${info}`;
    }
    case 'soloCut': {
      const n = e.wires.length;
      const qty = n === 2 ? 'both' : n === 4 ? 'all four' : `all ${n}`;
      return `${who(view, e.player)} solo-cut ${qty} ${plural(e.value)}.`;
    }
    case 'revealReds':
      return `${who(view, e.player)} revealed ${e.wires.length} red wire${e.wires.length === 1 ? '' : 's'}.`;
    case 'end':
      return outcomeTitle(e.outcome);
  }
}

/** Text of the turn indicator. */
export function turnText(view: PlayerView): string {
  if (view.phase === 'over') return outcomeTitle(view.outcome);
  if (view.pending) {
    return view.pending.chooser === view.me ? 'Your decision: answer the scanner' : `Waiting for ${seatName(view, view.pending.chooser)} to choose…`;
  }
  const mine = view.current === view.me;
  if (view.phase === 'setup') {
    return mine ? 'Setup: place your info token' : `Setup: waiting for ${seatName(view, view.current)}…`;
  }
  return mine ? 'Your turn' : `${seatName(view, view.current)}'s turn…`;
}

export function phaseLabel(view: PlayerView): string {
  return view.phase === 'setup' ? 'Setup' : view.phase === 'play' ? `Turn ${view.turn}` : 'Over';
}
