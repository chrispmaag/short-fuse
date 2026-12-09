/**
 * AI teammate. Uses ONLY the PlayerView (never GameState).
 *
 * Deduction model. Every wire I cannot see is either on a teammate's stand
 * (uncut) or set aside. From the view I know exactly which wires are still
 * unaccounted for: 4 copies of each blue value minus the ones I can see, the
 * unseen red/yellow kinds behind certain markers, and — for "?" markers — a
 * number r of the unseen possible kinds that are in play (any r-subset, equally
 * likely a priori). Each teammate stand is sorted, so a stand's hidden slots
 * are filled in ascending sort order; slots are bounded by the cut wires next
 * to them, info tokens pin a slot's value, Match/Mismatch tags relate
 * neighbours, Team Ping answers say which stands hold (or lack) a value, and a
 * failed cut in the log proves its actor held the value(s) named.
 *
 * Under a uniformly random deal, the posterior over "which hidden wires sit on
 * which stand" is proportional to the number of physical deals, i.e. to
 * ∏ 1/(copies of a value on a stand)!. A dynamic program over wire kinds in
 * ascending sort order (state = how many hidden slots of each stand are filled,
 * plus how many "?" kinds were used) counts every consistent arrangement
 * exactly, and a forward–backward pass gives the probability of every value at
 * every hidden slot. Multi-wire questions for detectors ("is none of these
 * three a 7?") are answered with one more restricted forward pass each. Tag
 * constraints between two hidden yellow/red wires are relaxed (over-approximated),
 * which never makes a true arrangement impossible.
 *
 * Policy (in order): answer a pending choice addressed to me; place the setup
 * token; reveal reds when forced; free anytime cards (Fuse Rewind, Recharge,
 * Marker Pen); solo cut; a certain dual cut; otherwise the best-scoring dual
 * cut over plain cuts, the Either-Or Probe and the detectors (success chance,
 * red risk penalised hard, a cost for spending a once-per-game item). Before an
 * uncertain cut it may ping for the value it is about to name, and switch on
 * the Shock Absorber.
 */
import {
  BLUE_COPIES,
  type CutValue,
  type Detector,
  type EquipmentId,
  type Intent,
  type PlayerId,
  type PlayerView,
  type Wire,
  type WireColor,
  type WireRef,
  type WireValue,
} from './types';

const EPS = 1e-9;
/** Score penalty per unit probability of cutting red (the bomb explodes). */
const RED_WEIGHT = 4;
/** Score penalty per unit probability of a survivable mistake (it also yields an info token). */
const MISS_WEIGHT = 0.3;
/** Score cost of spending once-per-game items (tuned by simulation: saving them for the last life pays off). */
const COST: Record<'scanner' | 'triple' | 'sweep' | 'probe', number> = { scanner: 0.5, triple: 0.3, sweep: 0.3, probe: 0.25 };
/** Slots per value considered for multi-wire detectors. */
const DETECTOR_TOP = 5;
/** Most (value set, teammate) groups searched for detector cuts per decision. */
const DETECTOR_GROUPS = 16;
/** DP-state visits allowed for detector evaluation per decision (keeps 5-seat tables responsive). */
const DETECTOR_BUDGET = 6_000_000;
/** Value pairs considered for the probe combined with a detector. */
const PROBE_PAIRS_TOP = 6;
/** Switch on the Shock Absorber before a cut whose success chance is below this. */
const ABSORB_BELOW = 0.85;
/** Ping the value about to be named when the best cut is below this. */
const PING_BELOW = 0.8;

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function decideAI(view: PlayerView, rand: () => number): Intent | null {
  if (view.phase === 'over') return null;
  if (view.pending) return view.pending.chooser === view.me ? choosePending(view) : null;
  if (view.current !== view.me) return null;
  if (view.phase === 'setup') return placeSetupToken(view, rand);
  return playTurn(view, rand);
}

// ---------------------------------------------------------------------------
// View helpers
// ---------------------------------------------------------------------------

function valueOf(w: Wire): WireValue {
  return w.color === 'blue' ? w.sort : w.color;
}

interface MyWire {
  stand: number;
  slot: number;
  wire: Wire;
}

function myUncut(view: PlayerView): MyWire[] {
  const out: MyWire[] = [];
  view.seats[view.me].stands.forEach((stand, s) =>
    stand.forEach((sv, i) => {
      if (!sv.cut && sv.wire) out.push({ stand: s, slot: i, wire: sv.wire });
    }),
  );
  return out;
}

/** How many wires of each play value are in play in total (blue: 4, yellow: setup count). */
function totalInPlay(view: PlayerView, v: CutValue): number {
  return v === 'yellow' ? view.setup.yellow.inPlay : BLUE_COPIES;
}

/** Cut wires of value v anywhere on the table. */
function cutCount(view: PlayerView, v: WireValue): number {
  let n = 0;
  for (const seat of view.seats)
    for (const stand of seat.stands) for (const sv of stand) if (sv.cut && sv.wire && valueOf(sv.wire) === v) n++;
  return n;
}

/** Copies of value v that I cannot see (in teammates' hands, for blue/yellow). */
function unseenCount(view: PlayerView, v: CutValue): number {
  const mine = myUncut(view).filter((m) => valueOf(m.wire) === v).length;
  return totalInPlay(view, v) - cutCount(view, v) - mine;
}

function cardReady(view: PlayerView, id: EquipmentId): boolean {
  return view.equipment.some((c) => c.id === id && c.unlocked && !c.used);
}

function pickBest<T>(items: T[], score: (t: T) => number, rand: () => number): T | null {
  let best: T[] = [];
  let bestScore = -Infinity;
  for (const it of items) {
    const s = score(it);
    if (s > bestScore + EPS) {
      bestScore = s;
      best = [it];
    } else if (Math.abs(s - bestScore) <= EPS) best.push(it);
  }
  if (best.length === 0) return null;
  return best[Math.min(best.length - 1, Math.floor(rand() * best.length))];
}

// ---------------------------------------------------------------------------
// Setup token, Marker Pen and pending choices
// ---------------------------------------------------------------------------

/**
 * Best own blue wire to reveal with an info token: a value I hold once or
 * three times (in a 2-player game the teammate then holds 3 or 1 copies, so
 * the token gives a certain dual cut followed by a solo cut for one of us).
 * Central slots split the stand best, so they win ties.
 */
function bestTokenWire(view: PlayerView, rand: () => number, minScore: number): MyWire | null {
  const tokened = new Set(view.infoTokens.filter((t) => t.at.player === view.me).map((t) => `${t.at.stand}/${t.at.slot}`));
  const blues = myUncut(view).filter((m) => m.wire.color === 'blue');
  const counts = new Map<number, number>();
  for (const m of blues) counts.set(m.wire.sort, (counts.get(m.wire.sort) ?? 0) + 1);
  const candidates = blues.filter((m) => !tokened.has(`${m.stand}/${m.slot}`));
  const score = (m: MyWire): number => {
    const c = counts.get(m.wire.sort)!;
    const base = c === 1 || c === 3 ? 3 : c === 2 ? 2 : 0;
    const len = view.seats[view.me].stands[m.stand].length;
    return base - 0.01 * Math.abs(m.slot - (len - 1) / 2);
  };
  const best = pickBest(candidates, score, rand);
  return best && score(best) >= minScore ? best : null;
}

function placeSetupToken(view: PlayerView, rand: () => number): Intent | null {
  const best = bestTokenWire(view, rand, -Infinity);
  return best ? { type: 'setupInfo', wire: { stand: best.stand, slot: best.slot } } : null;
}

function choosePending(view: PlayerView): Intent {
  const p = view.pending!;
  const wireOf = (o: WireRef): Wire | null => view.seats[o.player].stands[o.stand]?.[o.slot]?.wire ?? null;
  const best = (score: (o: WireRef) => number): Intent => {
    let option = 0;
    p.options.forEach((o, i) => {
      if (score(o) > score(p.options[option]) + EPS) option = i;
    });
    return { type: 'choose', option };
  };
  if (p.kind === 'scannerCut') return { type: 'choose', option: 0 };
  // ownCut: reveal the leftmost copy. Simulation (200 seeds/preset) showed no gain
  // from "most informative neighbour" or rightmost picks over this.
  if (p.kind === 'ownCut') return { type: 'choose', option: 0 };
  if (p.kind === 'scannerInfo') {
    // Reveal the wire the teammate is most likely to be able to cut (most unseen copies).
    return best((o) => {
      const w = wireOf(o);
      return !w || w.color === 'red' ? -1 : unseenCount(view, valueOf(w) as CutValue);
    });
  }
  // swapGive: give the wire that helps most. Best: one that leaves every remaining
  // copy of its value with the teammate (a solo cut for them); never a red.
  return best((o) => {
    const w = wireOf(o);
    if (!w) return -10;
    if (w.color === 'red') return -1;
    const v = valueOf(w) as CutValue;
    const mine = myUncut(view).filter((m) => valueOf(m.wire) === v).length;
    const theirs = unseenCount(view, v) + 1;
    const solo = mine === 1 && (theirs === 2 || theirs === 4) ? 3 : 0;
    return solo + 0.1 * theirs;
  });
}

// ---------------------------------------------------------------------------
// Turn policy
// ---------------------------------------------------------------------------

interface Candidate {
  intent: Intent;
  pSuccess: number;
  /** Probability the bomb explodes on red. */
  pRed: number;
  cost: number;
  /** Value(s) named, for Team Ping. */
  values: CutValue[];
}

function playTurn(view: PlayerView, rand: () => number): Intent | null {
  const mine = myUncut(view);
  if (mine.length === 0) return null;
  const values: CutValue[] = [];
  for (const m of mine) {
    const v = valueOf(m.wire);
    if (v !== 'red' && !values.includes(v)) values.push(v);
  }

  // Free anytime cards that never hurt (they do not end the turn).
  if (view.mistakes >= 1 && cardReady(view, 'fuseRewind')) return { type: 'useEquipment', use: { id: 'fuseRewind' } };
  if (cardReady(view, 'recharge') && view.seats[view.me].scannerUsed) {
    const seats = view.seats.filter((s) => s.scannerUsed).map((s) => s.id).slice(0, 2);
    return { type: 'useEquipment', use: { id: 'recharge', seats } };
  }
  if (cardReady(view, 'markerPen')) {
    const w = bestTokenWire(view, rand, 2.5);
    if (w) return { type: 'useEquipment', use: { id: 'markerPen', at: { stand: w.stand, slot: w.slot } } };
  }

  if (values.length === 0) return { type: 'revealReds' };

  // Solo cut: every remaining copy of the value is in my hand (always safe).
  for (const v of values) {
    const held = mine.filter((m) => valueOf(m.wire) === v).length;
    if ((held === 2 || held === 4) && totalInPlay(view, v) - cutCount(view, v) - held === 0) {
      return { type: 'soloCut', value: v };
    }
  }

  const model = buildModel(view);
  const dp = new Dp(model);
  const marg = dp.marginals();
  if (!marg || model.slots.length === 0) return fallbackCut(view, model, values, rand);

  const pOf = (slot: Slot, vals: readonly WireValue[]): number => {
    let p = 0;
    model.kinds.forEach((k, ki) => {
      if (vals.includes(k.value)) p += marg[slot.id][ki];
    });
    return p;
  };
  const pRed = (slot: Slot): number => pOf(slot, ['red']);

  // Single-target cuts, with and without the Either-Or Probe.
  const candidates: Candidate[] = [];
  const singles: { slot: Slot; v: CutValue; p: number }[] = [];
  for (const slot of model.slots) {
    for (const v of values) {
      const p = pOf(slot, [v]);
      singles.push({ slot, v, p });
      candidates.push({ intent: { type: 'dualCut', targets: [slot.ref], value: v }, pSuccess: p, pRed: pRed(slot), cost: 0, values: [v] });
    }
  }
  const certain = candidates.filter((c) => c.pSuccess >= 1 - 1e-7);
  if (certain.length > 0) return pickBest(certain, () => 0, rand)!.intent;

  const probe = cardReady(view, 'eitherOrProbe') && values.length >= 2;
  const pairs: [CutValue, CutValue][] = [];
  if (probe) {
    for (let i = 0; i < values.length; i++) for (let j = i + 1; j < values.length; j++) pairs.push([values[i], values[j]]);
    for (const slot of model.slots) {
      for (const [a, b] of pairs) {
        candidates.push({
          intent: { type: 'dualCut', targets: [slot.ref], value: a, value2: b },
          pSuccess: pOf(slot, [a, b]),
          pRed: pRed(slot),
          cost: COST.probe,
          values: [a, b],
        });
      }
    }
  }

  // Multi-wire detectors, only when no plain cut is nearly safe.
  const bestPlain = Math.max(...candidates.map((c) => c.pSuccess));
  if (bestPlain < 0.97) {
    const Z = dp.partition();
    // Work budget in DP-state visits: big tables (huge state spaces) evaluate fewer
    // detector cuts, best groups first. Deterministic (no clocks).
    let budget = DETECTOR_BUDGET;
    const evalTargets = (slots: Slot[], vals: CutValue[], detector: Detector, cost: number): void => {
      if (budget <= 0) return;
      budget -= 2 * dp.size;
      const ids = new Set(slots.map((s) => s.id));
      const none = dp.partition((s, k) => !ids.has(s.id) || !vals.includes(k.value as CutValue)) / Z;
      const allRed = slots.every((s) => pRed(s) > EPS) ? dp.partition((s, k) => !ids.has(s.id) || k.color === 'red') / Z : 0;
      const intent: Intent = { type: 'dualCut', targets: slots.map((s) => s.ref), value: vals[0], detector };
      if (vals.length > 1) intent.value2 = vals[1];
      candidates.push({ intent, pSuccess: 1 - none, pRed: allRed, cost, values: vals });
    };
    const scanner = !view.seats[view.me].scannerUsed;
    const triple = cardReady(view, 'tripleScanner');
    const sweep = cardReady(view, 'standSweep');
    const valueSets: { vals: CutValue[]; extra: number }[] = values.map((v) => ({ vals: [v], extra: 0 }));
    if (probe) {
      const ranked = pairs
        .map((pr) => ({ pr, best: Math.max(...model.slots.map((s) => pOf(s, pr))) }))
        .sort((x, y) => y.best - x.best)
        .slice(0, PROBE_PAIRS_TOP);
      for (const { pr } of ranked) valueSets.push({ vals: [...pr], extra: COST.probe });
    }
    // (value set, teammate) groups, best first; only the most promising are searched
    // so bigger tables (more teammates) cost about the same as 2 players.
    const groups: { vals: CutValue[]; extra: number; seat: PlayerId; top: Slot[]; score: number }[] = [];
    for (const { vals, extra } of valueSets) {
      for (const seat of view.seats) {
        if (seat.id === view.me) continue;
        const ranked = model.slots
          .filter((s) => s.ref.player === seat.id)
          .map((s) => ({ s, p: pOf(s, vals) }))
          .filter((x) => x.p > EPS)
          .sort((a, b) => b.p - a.p)
          .slice(0, DETECTOR_TOP);
        if (ranked.length === 0) continue;
        const score = ranked.slice(0, 3).reduce((n, x) => n + x.p, 0);
        groups.push({ vals, extra, seat: seat.id, top: ranked.map((x) => x.s), score });
      }
    }
    groups.sort((a, b) => b.score - a.score);
    for (const { vals, extra, seat: seatId, top } of groups.slice(0, DETECTOR_GROUPS)) {
      const noYellow = !vals.includes('yellow');
      const seat = view.seats[seatId];
      if (scanner) {
        for (let i = 0; i < top.length; i++)
          for (let j = i + 1; j < top.length; j++) evalTargets([top[i], top[j]], vals, 'scanner', COST.scanner + extra);
      }
      if (triple && noYellow) {
        for (let i = 0; i < top.length; i++)
          for (let j = i + 1; j < top.length; j++)
            for (let k = j + 1; k < top.length; k++) evalTargets([top[i], top[j], top[k]], vals, 'triple', COST.triple + extra);
      }
      if (sweep && noYellow) {
        for (const stand of model.stands) {
          if (stand.seat !== seat.id) continue;
          // A sweep must cover every uncut wire of the stand; all of them are hidden from me.
          const uncut = seat.stands[stand.slots[0].ref.stand].filter((sv) => !sv.cut).length;
          if (uncut === stand.slots.length) evalTargets(stand.slots, vals, 'sweep', COST.sweep + extra);
        }
      }
    }
  }

  const stabilized = view.stabilized;
  const finalLife = view.mistakes + 1 >= view.mistakeLimit;
  const score = (c: Candidate): number => {
    if (stabilized) return c.pSuccess - c.cost; // a miss is free this turn
    if (finalLife) return c.pSuccess;
    const pMiss = Math.max(0, 1 - c.pSuccess - c.pRed);
    return c.pSuccess - RED_WEIGHT * c.pRed - MISS_WEIGHT * pMiss - c.cost;
  };
  const best = pickBest(candidates, score, rand)!;

  if (!stabilized && best.pSuccess < PING_BELOW && cardReady(view, 'teamPing')) {
    const v = best.values.find((x): x is number => typeof x === 'number');
    if (v !== undefined) return { type: 'useEquipment', use: { id: 'teamPing', value: v } };
  }
  if (!stabilized && best.pSuccess < ABSORB_BELOW && cardReady(view, 'shockAbsorber')) {
    return { type: 'useEquipment', use: { id: 'shockAbsorber' } };
  }
  return best.intent;
}

/**
 * Used only if the model finds no consistent arrangement (should not happen):
 * any dual cut that respects the slot bounds, or failing that any dual cut.
 */
function fallbackCut(view: PlayerView, model: Model, values: CutValue[], rand: () => number): Intent | null {
  const options: Intent[] = [];
  for (const slot of model.slots) {
    for (const v of values) {
      const sort = v === 'yellow' ? null : v;
      if (slot.only !== null && slot.only !== v) continue;
      if (sort !== null && (sort < slot.lo || sort > slot.hi)) continue;
      options.push({ type: 'dualCut', targets: [slot.ref], value: v });
    }
  }
  if (options.length === 0) {
    for (const seat of view.seats) {
      if (seat.id === view.me) continue;
      seat.stands.forEach((st, s) =>
        st.forEach((sv, i) => {
          if (!sv.cut) options.push({ type: 'dualCut', targets: [{ player: seat.id, stand: s, slot: i }], value: values[0] });
        }),
      );
    }
  }
  if (options.length === 0) return null;
  return options[Math.min(options.length - 1, Math.floor(rand() * options.length))];
}

/**
 * The AI's belief about every wire it cannot see: for each hidden slot on a
 * teammate's stand, the probability of each play value. Null if no deal is
 * consistent with the view. Exposed for tests and potential UI hints.
 */
export function hiddenDistributions(view: PlayerView): { ref: WireRef; probs: Map<WireValue, number> }[] | null {
  const model = buildModel(view);
  const marg = new Dp(model).marginals();
  if (!marg) return null;
  return model.slots.map((slot) => {
    const probs = new Map<WireValue, number>();
    model.kinds.forEach((k, ki) => {
      if (marg[slot.id][ki] > 0) probs.set(k.value, (probs.get(k.value) ?? 0) + marg[slot.id][ki]);
    });
    return { ref: { ...slot.ref }, probs };
  });
}

// ---------------------------------------------------------------------------
// Model of the hidden wires
// ---------------------------------------------------------------------------

interface Kind {
  color: WireColor;
  sort: number;
  value: WireValue;
  /** Fixed number of hidden copies (group < 0), or 0/1 chosen by the DP (group ≥ 0). */
  count: number;
  /** Index into Model.groupSizes for kinds behind "?" markers, else −1. */
  group: number;
  /** Requirements from deductions: each is a set of model stand indices that must receive ≥ 1 copy. */
  holders: number[][];
}

interface Slot {
  id: number;
  ref: WireRef;
  /** Bounds from the nearest visible wires on the same stand. */
  lo: number;
  hi: number;
  /** Known value (info token, or a Match Tag with a visible neighbour), if any. */
  only: WireValue | null;
  /** Values this slot cannot have (Mismatch Tag with a visible neighbour, Team Ping "no"). */
  exclude: WireValue[];
  /** Match Tag with the next hidden slot (adjacent on the stand). */
  sameAsNext: boolean;
  /** Mismatch Tag with the next hidden slot (adjacent on the stand). */
  diffFromNext: boolean;
}

interface HiddenStand {
  seat: PlayerId;
  stand: number;
  slots: Slot[];
}

interface Model {
  kinds: Kind[];
  stands: HiddenStand[];
  slots: Slot[];
  /** For each "?" group: how many of its kinds are in play. */
  groupSizes: number[];
}

function buildModel(view: PlayerView): Model {
  const me = view.me;
  const blueMax = view.setup.blueMax;
  const seenBlue = new Array<number>(blueMax + 1).fill(0);
  const seenKinds = { yellow: new Set<number>(), red: new Set<number>() };
  for (const seat of view.seats) {
    for (const stand of seat.stands) {
      for (const sv of stand) {
        if (!sv.wire) continue;
        if (sv.wire.color === 'blue') seenBlue[sv.wire.sort] = (seenBlue[sv.wire.sort] ?? 0) + 1;
        else seenKinds[sv.wire.color].add(sv.wire.sort);
      }
    }
  }

  const key = (p: number, s: number, i: number): string => `${p}/${s}/${i}`;
  const tokenAt = new Map<string, CutValue>();
  for (const t of view.infoTokens) tokenAt.set(key(t.at.player, t.at.stand, t.at.slot), t.value);

  const stands: HiddenStand[] = [];
  const slots: Slot[] = [];
  const slotAt = new Map<string, Slot>();
  for (const seat of view.seats) {
    if (seat.id === me) continue;
    seat.stands.forEach((stand, s) => {
      const hidden: Slot[] = [];
      stand.forEach((sv, i) => {
        if (sv.wire) return;
        let lo = -Infinity;
        for (let j = i - 1; j >= 0; j--) {
          const w = stand[j].wire;
          if (w) {
            lo = w.sort;
            break;
          }
        }
        let hi = Infinity;
        for (let j = i + 1; j < stand.length; j++) {
          const w = stand[j].wire;
          if (w) {
            hi = w.sort;
            break;
          }
        }
        const slot: Slot = {
          id: slots.length,
          ref: { player: seat.id, stand: s, slot: i },
          lo,
          hi,
          only: tokenAt.get(key(seat.id, s, i)) ?? null,
          exclude: [],
          sameAsNext: false,
          diffFromNext: false,
        };
        slots.push(slot);
        hidden.push(slot);
        slotAt.set(key(seat.id, s, i), slot);
      });
      if (hidden.length > 0) stands.push({ seat: seat.id, stand: s, slots: hidden });
    });
  }

  // Match / Mismatch tags on teammates' stands.
  for (const l of view.labels) {
    if (l.player === me) continue;
    const a = slotAt.get(key(l.player, l.stand, l.slot));
    const b = slotAt.get(key(l.player, l.stand, l.slot + 1));
    const row = view.seats[l.player]?.stands[l.stand];
    if (!row) continue;
    if (a && b) {
      if (l.kind === 'equal') a.sameAsNext = true;
      else a.diffFromNext = true;
    } else if (a || b) {
      const hidden = (a ?? b)!;
      const known = row[a ? l.slot + 1 : l.slot]?.wire;
      if (!known) continue;
      const kv = valueOf(known);
      if (l.kind === 'equal') hidden.only ??= kv;
      else hidden.exclude.push(kv);
    }
  }

  const kinds: Kind[] = [];
  for (let v = 1; v <= blueMax; v++) {
    const count = BLUE_COPIES - seenBlue[v];
    if (count > 0) kinds.push({ color: 'blue', sort: v, value: v, count, group: -1, holders: [] });
  }
  const groupSizes: number[] = [];
  for (const color of ['yellow', 'red'] as const) {
    const markers = view.markers.filter((m) => m.color === color && !seenKinds[color].has(m.sort));
    const certain = markers.filter((m) => m.certain);
    const possible = markers.filter((m) => !m.certain);
    for (const m of certain) kinds.push({ color, sort: m.sort, value: color, count: 1, group: -1, holders: [] });
    const r = view.setup[color].inPlay - seenKinds[color].size - certain.length;
    if (possible.length === 0 || r <= 0) continue;
    if (r >= possible.length) {
      for (const m of possible) kinds.push({ color, sort: m.sort, value: color, count: 1, group: -1, holders: [] });
    } else {
      const g = groupSizes.push(r) - 1;
      for (const m of possible) kinds.push({ color, sort: m.sort, value: color, count: 0, group: g, holders: [] });
    }
  }
  kinds.sort((a, b) => a.sort - b.sort);
  const blueKind = (v: number): Kind | undefined => kinds.find((k) => k.color === 'blue' && k.sort === v);

  // Has seat x's hand changed by a swap, or lost a wire of value v to a cut, after log index i?
  const later = (i: number) => view.log.slice(i + 1);
  const swappedAfter = (i: number, x: PlayerId): boolean =>
    later(i).some((l) => l.type === 'equipment' && l.id === 'wireSwap' && (l.player === x || l.swap?.received.from.player === x || !l.swap));
  const cutAfter = (i: number, x: PlayerId, v: number, stand?: number): boolean =>
    later(i).some(
      (l) =>
        (l.type === 'dualCut' &&
          l.success &&
          (l.value === v || l.value2 === v) &&
          (l.cutOwn === undefined || l.cutTarget === undefined
            ? l.player === x || l.targets[0]?.player === x
            : (l.cutOwn.player === x && (stand === undefined || l.cutOwn.stand === stand)) ||
              (l.cutTarget.player === x && (stand === undefined || l.cutTarget.stand === stand)))) ||
        (l.type === 'soloCut' && l.player === x && l.value === v),
    );
  const standsOf = (x: PlayerId, stand?: number): number[] =>
    stands.flatMap((st, j) => (st.seat === x && (stand === undefined || st.stand === stand) ? [j] : []));

  view.log.forEach((e, i) => {
    // A failed cut by seat X naming blue V proves X held an uncut V then.
    if (e.type === 'dualCut' && !e.success && e.player !== me) {
      for (const v of [e.value, e.value2]) {
        if (typeof v !== 'number' || cutAfter(i, e.player, v) || swappedAfter(i, e.player)) continue;
        const req = standsOf(e.player);
        const kind = blueKind(v);
        if (kind && req.length > 0) kind.holders.push(req);
      }
    }
    // Team Ping answers about teammates' stands.
    if (e.type === 'equipment' && e.id === 'teamPing' && e.ping) {
      const v = e.ping.value;
      e.ping.answers.forEach((row, x) => {
        if (x === me || swappedAfter(i, x as PlayerId)) return;
        row.forEach((has, stand) => {
          if (has) {
            const req = standsOf(x as PlayerId, stand);
            const kind = blueKind(v);
            if (kind && req.length > 0 && !cutAfter(i, x as PlayerId, v, stand)) kind.holders.push(req);
          } else {
            for (const st of stands) if (st.seat === x && st.stand === stand) for (const sl of st.slots) sl.exclude.push(v);
          }
        });
      });
    }
  });

  return { kinds, stands, slots, groupSizes };
}

// ---------------------------------------------------------------------------
// Exact counting DP
// ---------------------------------------------------------------------------

type Restrict = (slot: Slot, kind: Kind) => boolean;

const FACT_INV = [1, 1, 1 / 2, 1 / 6, 1 / 24, 1 / 120];

/**
 * State: fill count of each hidden stand, then the used count of each "?"
 * group, packed into one integer (mixed radix). Kinds are placed in ascending
 * sort order, so each stand's hidden slots are filled left to right.
 */
class Dp {
  private readonly dims: number[];
  private readonly strides: number[];
  private readonly finalState: number;
  private readonly nStands: number;

  /** Number of DP states (cost of one pass is roughly proportional). */
  get size(): number {
    return this.dims.reduce((n, d) => n * d, 1);
  }

  constructor(private readonly model: Model) {
    this.nStands = model.stands.length;
    this.dims = [...model.stands.map((s) => s.slots.length + 1), ...model.groupSizes.map((r) => r + 1)];
    this.strides = [];
    let stride = 1;
    for (const d of this.dims) {
      this.strides.push(stride);
      stride *= d;
    }
    const full = [...model.stands.map((s) => s.slots.length), ...model.groupSizes];
    this.finalState = this.encode(full);
  }

  private encode(vec: number[]): number {
    let idx = 0;
    for (let d = 0; d < vec.length; d++) idx += vec[d] * this.strides[d];
    return idx;
  }

  private decode(idx: number): number[] {
    return this.dims.map((d, i) => Math.floor(idx / this.strides[i]) % d);
  }

  private allows(slot: Slot, kind: Kind, restrict?: Restrict): boolean {
    if (kind.sort < slot.lo || kind.sort > slot.hi) return false;
    if (slot.only !== null && slot.only !== kind.value) return false;
    if (slot.exclude.length > 0 && slot.exclude.includes(kind.value)) return false;
    return !restrict || restrict(slot, kind);
  }

  /** Can `c` copies of `kind` go into stand j's hidden slots fill..fill+c−1? */
  private canPlace(j: number, fill: number, c: number, kind: Kind, restrict?: Restrict): boolean {
    const slots = this.model.stands[j].slots;
    if (fill + c > slots.length) return false;
    for (let q = 0; q < c; q++) if (!this.allows(slots[fill + q], kind, restrict)) return false;
    if (kind.color === 'blue' && c > 0) {
      // Blue copies of one value are placed together: a Match Tag may not straddle
      // the end of the run, and a Mismatch Tag may not sit inside it.
      for (let q = 0; q + 1 < c; q++) if (slots[fill + q].diffFromNext) return false;
      const last = fill + c - 1;
      if (slots[last].sameAsNext && last + 1 < slots.length) return false;
    }
    return true;
  }

  /** Calls cb(next state, weight, copies per stand) for every way to place kind t from `state`. */
  private transitions(
    t: number,
    state: number,
    restrict: Restrict | undefined,
    cb: (next: number, w: number, counts: number[]) => void,
  ): void {
    const kind = this.model.kinds[t];
    const vec = this.decode(state);
    const k = this.nStands;
    const counts = new Array<number>(k).fill(0);

    if (kind.group >= 0) {
      cb(state, 1, counts); // this "?" kind is set aside (or simply not in play)
      const gd = k + kind.group;
      if (vec[gd] >= this.model.groupSizes[kind.group]) return;
      for (let j = 0; j < k; j++) {
        if (!this.canPlace(j, vec[j], 1, kind, restrict)) continue;
        counts[j] = 1;
        cb(state + this.strides[j] + this.strides[gd], 1, counts);
        counts[j] = 0;
      }
      return;
    }

    const rec = (j: number, left: number, w: number, next: number): void => {
      if (j === k - 1) {
        if (!this.canPlace(j, vec[j], left, kind, restrict)) return;
        counts[j] = left;
        if (kind.holders.length === 0 || this.holdersSatisfied(kind, counts)) {
          cb(next + left * this.strides[j], w * FACT_INV[left], counts);
        }
        counts[j] = 0;
        return;
      }
      for (let c = 0; c <= left; c++) {
        if (!this.canPlace(j, vec[j], c, kind, restrict)) continue;
        counts[j] = c;
        rec(j + 1, left - c, w * FACT_INV[c], next + c * this.strides[j]);
      }
      counts[j] = 0;
    };
    if (k === 0) {
      if (kind.count === 0) cb(state, 1, counts);
      return;
    }
    rec(0, kind.count, 1, state);
  }

  private holdersSatisfied(kind: Kind, counts: number[]): boolean {
    return kind.holders.every((req) => req.some((j) => counts[j] > 0));
  }

  private forward(restrict?: Restrict): Map<number, number>[] {
    const layers: Map<number, number>[] = [new Map([[0, 1]])];
    for (let t = 0; t < this.model.kinds.length; t++) {
      const next = new Map<number, number>();
      for (const [state, f] of layers[t]) {
        this.transitions(t, state, restrict, (n, w) => next.set(n, (next.get(n) ?? 0) + f * w));
      }
      layers.push(next);
    }
    return layers;
  }

  /** Total weight of all consistent arrangements (optionally restricted). */
  partition(restrict?: Restrict): number {
    return this.forward(restrict)[this.model.kinds.length].get(this.finalState) ?? 0;
  }

  /** marg[slotId][kindIndex] = P(that slot holds that kind), or null if nothing is consistent. */
  marginals(): number[][] | null {
    const K = this.model.kinds.length;
    const F = this.forward();
    const Z = F[K].get(this.finalState) ?? 0;
    if (!(Z > 0)) return null;
    const B: Map<number, number>[] = new Array(K + 1);
    B[K] = new Map([[this.finalState, 1]]);
    for (let t = K - 1; t >= 0; t--) {
      const layer = new Map<number, number>();
      for (const state of F[t].keys()) {
        let b = 0;
        this.transitions(t, state, undefined, (n, w) => (b += w * (B[t + 1].get(n) ?? 0)));
        if (b > 0) layer.set(state, b);
      }
      B[t] = layer;
    }
    const marg = this.model.slots.map(() => new Array<number>(K).fill(0));
    for (let t = 0; t < K; t++) {
      for (const [state, f] of F[t]) {
        if (!B[t].has(state)) continue;
        const vec = this.decode(state);
        this.transitions(t, state, undefined, (n, w, counts) => {
          const b = B[t + 1].get(n);
          if (!b) return;
          const p = (f * w * b) / Z;
          for (let j = 0; j < counts.length; j++) {
            const slots = this.model.stands[j].slots;
            for (let q = 0; q < counts[j]; q++) marg[slots[vec[j] + q].id][t] += p;
          }
        });
      }
    }
    return marg;
  }
}
