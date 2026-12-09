/**
 * Pure helpers that derive what the local player may do from a PlayerView.
 * The engine remains the authority: these only decide which controls to show.
 */
import {
  BLUE_COPIES,
  BLUE_MAX,
  COLORED_KINDS,
  wireValue,
  type CutValue,
  type InfoToken,
  type OwnRef,
  type PlayerId,
  type PlayerView,
  type SetupConfig,
  type Wire,
  type WireRef,
  type WireValue,
} from '../engine/types';

export const STAND_LETTERS = 'ABCDE';

export function refKey(r: WireRef): string {
  return `${r.player}-${r.stand}-${r.slot}`;
}

export function sameRef(a: WireRef, b: WireRef): boolean {
  return a.player === b.player && a.stand === b.stand && a.slot === b.slot;
}

/** "A3" — stand letter + 1-based slot. */
export function posLabel(r: { stand: number; slot: number }): string {
  return `${STAND_LETTERS[r.stand] ?? r.stand + 1}${r.slot + 1}`;
}

/** "7", "yellow", "red". */
export function valueLabel(v: WireValue): string {
  return typeof v === 'number' ? String(v) : v;
}

/** "blue 7", "yellow", "red". */
export function wireText(w: Wire): string {
  return w.color === 'blue' ? `blue ${w.sort}` : w.color;
}

/** Stable string for a CutValue, used in test ids: 7 → "7", 'yellow' → "yellow". */
export function valueId(v: CutValue): string {
  return String(v);
}

/** Other seats in clockwise (turn) order, starting with the seat after me. */
export function othersClockwise(view: PlayerView): PlayerId[] {
  const n = view.seats.length || view.playerCount;
  const out: PlayerId[] = [];
  for (let k = 1; k < n; k++) out.push(((view.me + k) % n) as PlayerId);
  return out;
}

/** "Bob" with one teammate, "a teammate" with several. */
export function teammateWord(view: PlayerView): string {
  const others = othersClockwise(view);
  return others.length === 1 ? seatName(view, others[0]) : 'a teammate';
}

export function teammateOf(view: PlayerView): PlayerId {
  const other = view.seats.find((s) => s.id !== view.me);
  return (other?.id ?? ((view.me + 1) % view.playerCount)) as PlayerId;
}

export function seatName(view: PlayerView, p: PlayerId): string {
  return view.seats[p]?.name || `Player ${p + 1}`;
}

/** True if it is my move right now (setup placement or a play turn), with no pending choice open. */
export function isMyMove(view: PlayerView): boolean {
  return view.phase !== 'over' && view.pending === null && view.current === view.me;
}

export function canPlaceSetupToken(view: PlayerView): boolean {
  return view.phase === 'setup' && isMyMove(view);
}

export function isMyPlayTurn(view: PlayerView): boolean {
  return view.phase === 'play' && isMyMove(view);
}

/** Uncut wires in my hand, with their position. */
export function myUncut(view: PlayerView): { ref: OwnRef; wire: Wire }[] {
  const out: { ref: OwnRef; wire: Wire }[] = [];
  view.seats[view.me]?.stands.forEach((stand, s) =>
    stand.forEach((slot, i) => {
      if (!slot.cut && slot.wire) out.push({ ref: { stand: s, slot: i }, wire: slot.wire });
    }),
  );
  return out;
}

/** Values I can name in a dual cut: my uncut blue numbers ascending, then 'yellow' if I hold one. */
export function heldValues(view: PlayerView): CutValue[] {
  const nums = new Set<number>();
  let yellow = false;
  for (const { wire } of myUncut(view)) {
    if (wire.color === 'blue') nums.add(wire.sort);
    else if (wire.color === 'yellow') yellow = true;
  }
  const out: CutValue[] = [...nums].sort((a, b) => a - b);
  if (yellow) out.push('yellow');
  return out;
}

/** Number of cut (face-up) wires of play value v anywhere on the table. */
export function cutCount(view: PlayerView, v: WireValue): number {
  let n = 0;
  for (const seat of view.seats) for (const stand of seat.stands) for (const slot of stand) if (slot.cut && slot.wire && wireValue(slot.wire) === v) n++;
  return n;
}

/** How many wires of value v are in play: 4 per blue value ≤ blueMax, yellow.inPlay for yellow. */
export function totalInPlay(view: PlayerView, v: CutValue): number {
  if (v === 'yellow') return view.setup.yellow.inPlay;
  return v >= 1 && v <= view.setup.blueMax ? BLUE_COPIES : 0;
}

/** Values I may solo-cut now (R-solo), derived from the view. */
export function soloValues(view: PlayerView): CutValue[] {
  if (!isMyPlayTurn(view)) return [];
  const mine = myUncut(view);
  return heldValues(view).filter((v) => {
    const remaining = totalInPlay(view, v) - cutCount(view, v);
    const inHand = mine.filter(({ wire }) => wireValue(wire) === v).length;
    return remaining === inHand && (remaining === 2 || remaining === 4);
  });
}

/** R-reveal: I still hold uncut wires and every one of them is red. */
export function canRevealReds(view: PlayerView): boolean {
  if (!isMyPlayTurn(view)) return false;
  const mine = myUncut(view);
  return mine.length > 0 && mine.every(({ wire }) => wire.color === 'red');
}

/** Info tokens pointing at a given wire (deduplicated by value). */
export function tokensAt(view: PlayerView, ref: WireRef): InfoToken[] {
  const seen = new Set<string>();
  return view.infoTokens.filter((t) => {
    if (!sameRef(t.at, ref)) return false;
    const k = String(t.value);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Mirrors R-setup-colored validation so the lobby can explain a bad custom setup inline. */
export function customSetupError(cfg: SetupConfig): string | null {
  const int = (n: number) => Number.isInteger(n);
  if (!int(cfg.blueMax) || cfg.blueMax < 1 || cfg.blueMax > BLUE_MAX) return `Blue wires: choose a highest value from 1 to ${BLUE_MAX}.`;
  for (const [name, spec] of [
    ['Red', cfg.red],
    ['Yellow', cfg.yellow],
  ] as const) {
    if (!int(spec.inPlay) || !int(spec.drawn)) return `${name}: use whole numbers.`;
    if (spec.drawn < 0 || spec.drawn > COLORED_KINDS) return `${name}: markers drawn must be 0 to ${COLORED_KINDS}.`;
    if (spec.inPlay < 0) return `${name}: wires in play cannot be negative.`;
    if (spec.inPlay > spec.drawn) return `${name}: wires in play (${spec.inPlay}) cannot exceed markers drawn (${spec.drawn}).`;
  }
  if (cfg.yellow.inPlay % 2 !== 0) return 'Yellow: wires in play must be even (0, 2, 4…) so they can be cut in pairs.';
  return null;
}

/** One-line description of a setup, e.g. "Blue 1–12 · 1 red · 2 of 3 yellow". */
export function setupSummary(cfg: SetupConfig): string {
  const col = (name: string, s: { inPlay: number; drawn: number }) => {
    if (s.drawn === 0 || (s.inPlay === 0 && s.drawn === 0)) return `no ${name}`;
    return s.inPlay === s.drawn ? `${s.inPlay} ${name}` : `${s.inPlay} of ${s.drawn} ${name}`;
  };
  return `Blue 1–${cfg.blueMax} · ${col('red', cfg.red)} · ${col('yellow', cfg.yellow)}${cfg.equipment ? ' · equipment' : ''}`;
}

// ---------------------------------------------------------------------------
// v2: labels, detectors, last-turn highlight
// ---------------------------------------------------------------------------

/** Left slots of my adjacent pairs that may carry a new Match (equal) / Mismatch (notEqual) tag (R-labels). */
export function labelPairs(view: PlayerView, kind: 'equal' | 'notEqual'): OwnRef[] {
  const out: OwnRef[] = [];
  const labels = view.labels ?? [];
  view.seats[view.me]?.stands.forEach((stand, s) => {
    for (let i = 0; i + 1 < stand.length; i++) {
      const a = stand[i];
      const b = stand[i + 1];
      if (!a.wire || !b.wire || (a.cut && b.cut)) continue;
      if (labels.some((l) => l.player === view.me && l.stand === s && l.slot === i)) continue;
      const same = wireValue(a.wire) === wireValue(b.wire);
      if (same === (kind === 'equal')) out.push({ stand: s, slot: i });
    }
  });
  return out;
}

/** Uncut wires on one stand of a seat. */
export function uncutOnStand(view: PlayerView, player: PlayerId, stand: number): WireRef[] {
  const out: WireRef[] = [];
  view.seats[player]?.stands[stand]?.forEach((slot, i) => {
    if (!slot.cut) out.push({ player, stand, slot: i });
  });
  return out;
}

/** Wires touched by the latest dualCut / soloCut / revealReds of ANOTHER seat, unless I have acted since. */
export function lastTurnRefs(view: PlayerView): WireRef[] {
  for (let i = view.log.length - 1; i >= 0; i--) {
    const e = view.log[i];
    if (e.type === 'end') continue;
    if (e.player === view.me) return [];
    if (e.type === 'soloCut' || e.type === 'revealReds') return e.wires;
    if (e.type === 'dualCut') {
      if (e.success) return [e.cutTarget, e.cutOwn].filter((r): r is WireRef => !!r);
      if (e.info) return [e.info.at];
      return e.red ? e.targets : [];
    }
  }
  return [];
}
