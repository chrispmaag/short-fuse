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
 * to them, and info tokens pin a slot's value.
 *
 * Under a uniformly random deal, the posterior over "which hidden wires sit on
 * which stand" is proportional to the number of physical deals, i.e. to
 * ∏ 1/(copies of a value on a stand)!. A dynamic program over wire kinds in
 * ascending sort order (state = how many hidden slots of each stand are filled,
 * plus how many "?" kinds were used) counts every consistent arrangement
 * exactly, and a forward–backward pass gives the exact probability of every
 * value at every hidden slot. Pairwise questions for the Dual Scanner ("is
 * neither of these two a 7?") are answered with one more restricted forward
 * pass each. All of this is a few thousand operations per pass for 2 players.
 *
 * Policy (in order): answer a pending choice addressed to me; place the setup
 * info token; reveal reds when forced; solo cut whenever legal; a certain
 * dual cut; otherwise the best-scoring dual cut (success probability, with red
 * risk penalised hard and the Dual Scanner used when it pays off).
 */
import {
  BLUE_COPIES,
  type CutValue,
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
/** Score cost of spending the once-per-game Dual Scanner (tuned by simulation: saving it for the last life pays off). */
const SCANNER_COST = 0.5;
/** Slots per value considered for Dual Scanner pairs. */
const SCANNER_TOP = 5;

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
function cutCount(view: PlayerView, v: CutValue): number {
  let n = 0;
  for (const seat of view.seats)
    for (const stand of seat.stands) for (const sv of stand) if (sv.cut && sv.wire && valueOf(sv.wire) === v) n++;
  return n;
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
// Setup token and pending choices
// ---------------------------------------------------------------------------

/**
 * The opening token helps most on a value I hold once or three times: in a
 * 2-player game the teammate then holds 3 or 1 copies, so the token gives a
 * certain dual cut followed by a solo cut for one of us. Central slots split
 * the stand best, so they win ties.
 */
function placeSetupToken(view: PlayerView, rand: () => number): Intent | null {
  const blues = myUncut(view).filter((m) => m.wire.color === 'blue');
  if (blues.length === 0) return null;
  const counts = new Map<number, number>();
  for (const m of blues) counts.set(m.wire.sort, (counts.get(m.wire.sort) ?? 0) + 1);
  const best = pickBest(
    blues,
    (m) => {
      const c = counts.get(m.wire.sort)!;
      const base = c === 1 || c === 3 ? 3 : c === 2 ? 2 : 0;
      const len = view.seats[view.me].stands[m.stand].length;
      return base - 0.01 * Math.abs(m.slot - (len - 1) / 2);
    },
    rand,
  )!;
  return { type: 'setupInfo', wire: { stand: best.stand, slot: best.slot } };
}

function choosePending(view: PlayerView): Intent {
  const p = view.pending!;
  if (p.kind === 'scannerCut') return { type: 'choose', option: 0 };
  // scannerInfo: both options are my wires. Reveal the one the teammate is
  // most likely to be able to cut (most copies of its value unseen by me).
  const unseen = (o: WireRef): number => {
    const w = view.seats[o.player].stands[o.stand][o.slot].wire;
    if (!w || w.color === 'red') return -1;
    const v = valueOf(w) as CutValue;
    const mine = myUncut(view).filter((m) => valueOf(m.wire) === v).length;
    return totalInPlay(view, v) - cutCount(view, v) - mine;
  };
  return { type: 'choose', option: unseen(p.options[1]) > unseen(p.options[0]) ? 1 : 0 };
}

// ---------------------------------------------------------------------------
// Turn policy
// ---------------------------------------------------------------------------

interface Candidate {
  intent: Intent;
  score: number;
}

function playTurn(view: PlayerView, rand: () => number): Intent | null {
  const mine = myUncut(view);
  if (mine.length === 0) return null;
  const values: CutValue[] = [];
  for (const m of mine) {
    const v = valueOf(m.wire);
    if (v !== 'red' && !values.includes(v)) values.push(v);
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
  if (!marg) return fallbackCut(view, model, values, rand);

  const finalLife = view.mistakes + 1 >= view.mistakeLimit;
  const score = (pSuccess: number, pRed: number): number => {
    const pMiss = Math.max(0, 1 - pSuccess - pRed);
    return finalLife ? pSuccess : pSuccess - RED_WEIGHT * pRed - MISS_WEIGHT * pMiss;
  };

  const pValue = (slot: Slot, v: CutValue): number => {
    let p = 0;
    model.kinds.forEach((k, ki) => {
      if (k.value === v) p += marg[slot.id][ki];
    });
    return p;
  };
  const pRed = (slot: Slot): number => {
    let p = 0;
    model.kinds.forEach((k, ki) => {
      if (k.color === 'red') p += marg[slot.id][ki];
    });
    return p;
  };

  // Single-target dual cuts.
  const singles: (Candidate & { slot: Slot; value: CutValue; p: number })[] = [];
  for (const slot of model.slots) {
    const red = pRed(slot);
    for (const v of values) {
      const p = pValue(slot, v);
      singles.push({ intent: { type: 'dualCut', targets: [slot.ref], value: v }, score: score(p, red), slot, value: v, p });
    }
  }
  if (singles.length === 0) return fallbackCut(view, model, values, rand);

  const certain = singles.filter((c) => c.p >= 1 - 1e-7);
  if (certain.length > 0) return pickBest(certain, () => 0, rand)!.intent;

  const candidates: Candidate[] = [...singles];
  const bestSingle = Math.max(...singles.map((c) => c.p));
  if (!view.seats[view.me].scannerUsed && bestSingle < 0.97) {
    const Z = dp.partition();
    for (const v of values) {
      const top = singles
        .filter((c) => c.value === v && c.p > EPS)
        .sort((a, b) => b.p - a.p)
        .slice(0, SCANNER_TOP);
      for (let i = 0; i < top.length; i++) {
        for (let j = i + 1; j < top.length; j++) {
          const a = top[i].slot;
          const b = top[j].slot;
          if (a.ref.player !== b.ref.player) continue;
          const pair = new Set([a.id, b.id]);
          const neither = dp.partition((s, k) => !pair.has(s.id) || k.value !== v) / Z;
          const bothRed = pRed(a) > EPS && pRed(b) > EPS ? dp.partition((s, k) => !pair.has(s.id) || k.color === 'red') / Z : 0;
          candidates.push({
            intent: { type: 'dualCut', targets: [a.ref, b.ref], value: v },
            score: score(1 - neither, bothRed) - (finalLife ? 0 : SCANNER_COST),
          });
        }
      }
    }
  }
  return pickBest(candidates, (c) => c.score, rand)!.intent;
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
    for (const slot of model.slots) options.push({ type: 'dualCut', targets: [slot.ref], value: values[0] });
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
  /** Seats that must receive at least one copy (log deductions). */
  holders: PlayerId[];
}

interface Slot {
  id: number;
  ref: WireRef;
  /** Bounds from the nearest visible wires on the same stand. */
  lo: number;
  hi: number;
  /** Value shown by an info token on this (uncut) slot, if any. */
  only: CutValue | null;
}

interface HiddenStand {
  seat: PlayerId;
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

  const tokenAt = new Map<string, CutValue>();
  for (const t of view.infoTokens) tokenAt.set(`${t.at.player}/${t.at.stand}/${t.at.slot}`, t.value);

  const stands: HiddenStand[] = [];
  const slots: Slot[] = [];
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
          only: tokenAt.get(`${seat.id}/${s}/${i}`) ?? null,
        };
        slots.push(slot);
        hidden.push(slot);
      });
      if (hidden.length > 0) stands.push({ seat: seat.id, slots: hidden });
    });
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

  // Log deduction: a failed dual cut by seat X naming blue V proves X held an
  // uncut V then; unless one of X's V wires has been cut since, X still does.
  view.log.forEach((e, i) => {
    if (e.type !== 'dualCut' || e.success || e.player === me || typeof e.value !== 'number') return;
    const x = e.player;
    const v = e.value;
    const consumed = view.log.slice(i + 1).some(
      (l) =>
        (l.type === 'dualCut' &&
          l.success &&
          l.value === v &&
          (l.player === x || l.cutTarget?.player === x)) ||
        (l.type === 'soloCut' && l.player === x && l.value === v),
    );
    const kind = kinds.find((k) => k.color === 'blue' && k.sort === v);
    if (!consumed && kind && !kind.holders.includes(x)) kind.holders.push(x);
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
    return !restrict || restrict(slot, kind);
  }

  /** Can `c` copies of `kind` go into stand j's hidden slots fill..fill+c−1? */
  private canPlace(j: number, fill: number, c: number, kind: Kind, restrict?: Restrict): boolean {
    const slots = this.model.stands[j].slots;
    if (fill + c > slots.length) return false;
    for (let q = 0; q < c; q++) if (!this.allows(slots[fill + q], kind, restrict)) return false;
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
        if (!this.canPlace(j, vec[j], c, kind, restrict)) break; // more copies only gets harder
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
    return kind.holders.every((seat) => this.model.stands.some((s, j) => s.seat === seat && counts[j] > 0));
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
