/** Plain-English text for the log, the turn indicator and the end screen. */
import { EQUIPMENT, type CutValue, type Detector, type LogEntry, type Outcome, type PlayerId, type PlayerView, type WireRef } from '../engine/types';
import { STAND_LETTERS, posLabel, seatName, valueLabel } from './rules';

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
  return `${owner} wire${pos.length > 1 ? 's' : ''} ${joinAnd(pos)}`;
}

function joinAnd(items: string[]): string {
  if (items.length <= 2) return items.join(' and ');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "Ada's A3" / "your B5". */
function at(view: PlayerView, r: WireRef): string {
  return `${whose(view, r.player)} ${posLabel(r)}`;
}

export const DETECTOR_NAME: Record<Detector, string> = { scanner: 'Dual Scanner', triple: 'Triple Scanner', sweep: 'Stand Sweep' };

export function equipName(id: string): string {
  return EQUIPMENT.find((e) => e.id === id)?.name ?? id;
}

function equipmentSentence(view: PlayerView, e: Extract<LogEntry, { type: 'equipment' }>): string {
  const actor = who(view, e.player);
  const used = `${actor} used ${equipName(e.id)}`;
  const their = e.player === view.me ? 'your' : 'their';
  switch (e.id) {
    case 'markerPen':
      return e.info ? `${used}: info token on ${their} wire ${posLabel(e.info.at)} (${valueLabel(e.info.value)}).` : `${used}.`;
    case 'matchTag':
    case 'mismatchTag': {
      if (!e.label) return `${used}.`;
      const a = posLabel(e.label);
      const b = posLabel({ stand: e.label.stand, slot: e.label.slot + 1 });
      return `${used}: ${their} wires ${a} and ${b} are ${e.label.kind === 'equal' ? 'the same value' : 'different values'}.`;
    }
    case 'fuseRewind':
      return `${used}: detonator back to ${e.mistakes ?? view.mistakes}/${view.mistakeLimit}.`;
    case 'recharge':
      return e.seats?.length ? `${used}: Dual Scanner recharged for ${joinAnd(e.seats.map((p) => (p === view.me ? 'you' : seatName(view, p))))}.` : `${used}.`;
    case 'teamPing': {
      if (!e.ping) return `${used}.`;
      const parts: string[] = [];
      e.ping.answers.forEach((stands, p) =>
        stands.forEach((yes, s) => parts.push(`${p === view.me ? 'your' : `${seatName(view, p as PlayerId)}'s`} stand ${STAND_LETTERS[s]} ${yes ? 'YES' : 'no'}`)),
      );
      return `${used} for ${e.ping.value}: ${parts.join(', ')}.`;
    }
    case 'shockAbsorber':
      return `${actor} activated the Shock Absorber: a miss this turn won't count.`;
    case 'handOff':
      return e.next !== undefined ? `${used}: ${e.next === view.me ? 'you go' : `${seatName(view, e.next)} goes`} next.` : `${used}.`;
    case 'wireSwap': {
      if (!e.swap) return `${used}.`;
      const { given, received } = e.swap;
      return `${used}: ${at(view, given.from)} moved to ${at(view, given.to)}, and ${at(view, received.from)} moved to ${at(view, received.to)}.`;
    }
    default:
      return `${used}.`;
  }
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
      const detector: Detector | undefined = e.detector ?? (e.targets.length === 2 ? 'scanner' : undefined);
      const named = e.value2 !== undefined ? `${valueLabel(e.value)} or ${valueLabel(e.value2)}` : valueLabel(e.value);
      const probe = e.value2 !== undefined ? ' with the Either-Or Probe' : '';
      const head = detector
        ? `${who(view, e.player)} used the ${DETECTOR_NAME[detector]}${probe} on ${refs(view, e.targets)}, naming ${named}`
        : `${who(view, e.player)} named ${named}${probe} on ${refs(view, e.targets)}`;
      if (e.success) {
        const where = detector && e.cutTarget ? ` on ${posLabel(e.cutTarget)}` : '';
        const revealed = e.cutOwn ? `, revealing ${at(view, e.cutOwn)}` : '';
        return `${head}: correct${where}! ${e.value2 !== undefined ? 'Two wires' : `Two ${plural(e.value)}`} cut${revealed}.`;
      }
      if (e.stabilized) {
        const info = e.info ? ` Info token: ${posLabel(e.info.at)} is ${e.info.value === 'yellow' ? 'yellow' : `a ${e.info.value}`}.` : '';
        return `${head}: wrong, but the Shock Absorber held (no mistake).${info}`;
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
    case 'equipment':
      return equipmentSentence(view, e);
    case 'revealReds':
      return `${who(view, e.player)} revealed ${e.wires.length} red wire${e.wires.length === 1 ? '' : 's'}.`;
    case 'end':
      return outcomeTitle(e.outcome);
  }
}

/** Text of the turn indicator. */
/** True when this seat must act now: its turn, or a pending choice addressed to it. */
export function isMyMove(view: PlayerView): boolean {
  if (view.phase === 'over') return false;
  if (view.pending) return view.pending.chooser === view.me;
  return view.current === view.me;
}

export function turnText(view: PlayerView): string {
  if (view.phase === 'over') return outcomeTitle(view.outcome);
  if (view.pending) {
    const kind = view.pending.kind;
    if (view.pending.chooser !== view.me) {
      const name = seatName(view, view.pending.chooser);
      return kind === 'ownCut' ? `${name} is choosing which wire to reveal…` : `Waiting for ${name} to choose…`;
    }
    if (kind === 'ownCut') return 'Correct! Choose which wire to reveal';
    return kind === 'swapGive' ? 'Your decision: pick a wire to swap' : 'Your decision: answer the scanner';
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
