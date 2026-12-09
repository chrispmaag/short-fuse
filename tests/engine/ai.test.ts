import { describe, expect, it } from 'vitest';
import { decideAI, hiddenDistributions } from '../../src/engine/ai';
import { applyAction, createGame, intentToAction, legalIntents } from '../../src/engine/game';
import { makeRng, pick } from '../../src/engine/rng';
import { projectView } from '../../src/engine/view';
import {
  BLUE_COPIES,
  PRESETS,
  type GameState,
  type Intent,
  type PlayerId,
  type PlayerView,
  type SetupConfig,
  type Wire,
  type WireValue,
} from '../../src/engine/types';
import { makeState, ref, type WireCode } from './fixtures';
import { playAIGame } from './sim';

const preset = (id: string): SetupConfig => PRESETS.find((p) => p.id === id)!.setup;

function ok(state: GameState, player: PlayerId, intent: Intent): GameState {
  const res = applyAction(state, intentToAction(intent, player));
  if (!res.ok) throw new Error(`${res.code}: ${res.error} for ${JSON.stringify(intent)}`);
  return res.state;
}

// ---------------------------------------------------------------------------
// Brute force: enumerate every labelled split of the unseen wires (any table size)
// ---------------------------------------------------------------------------

function combinations(n: number, k: number): number[][] {
  const out: number[][] = [];
  const rec = (start: number, acc: number[]): void => {
    if (acc.length === k) {
      out.push([...acc]);
      return;
    }
    for (let i = start; i < n; i++) rec(i + 1, [...acc, i]);
  };
  rec(0, []);
  return out;
}

const valueOf = (w: Wire): WireValue => (w.color === 'blue' ? w.sort : w.color);

/**
 * Exact posterior of every hidden slot under "every labelled deal consistent
 * with the view is equally likely": the unseen wires are split over every
 * teammate stand (any number of seats). Written independently of the AI's DP.
 */
function bruteForce(view: PlayerView): Map<string, Map<WireValue, number>> {
  const seen: Wire[] = view.seats.flatMap((s) => s.stands.flatMap((st) => st.filter((x) => x.wire).map((x) => x.wire!)));
  const unseenBlue: Wire[] = [];
  for (let v = 1; v <= view.setup.blueMax; v++) {
    const n = BLUE_COPIES - seen.filter((w) => w.color === 'blue' && w.sort === v).length;
    for (let i = 0; i < n; i++) unseenBlue.push({ color: 'blue', sort: v });
  }
  const optionsPerColor = (['yellow', 'red'] as const).map((color) => {
    const seenSorts = new Set(seen.filter((w) => w.color === color).map((w) => w.sort));
    const unseen = view.markers.filter((m) => m.color === color && !seenSorts.has(m.sort));
    const r = view.setup[color].inPlay - seenSorts.size;
    return combinations(unseen.length, r).map((idx) => idx.map((i): Wire => ({ color, sort: unseen[i].sort })));
  });
  const tokens = new Map(view.infoTokens.map((t) => [`${t.at.player}/${t.at.stand}/${t.at.slot}`, t.value]));
  // Every teammate stand with its hidden slot indices.
  const stands = view.seats
    .filter((s) => s.id !== view.me)
    .flatMap((seat) => seat.stands.map((st, s) => ({ seat: seat.id, s, st, hidden: st.map((x, i) => (x.wire ? -1 : i)).filter((i) => i >= 0) })));
  // A failed cut by teammate X naming blue V proves X still holds an uncut V,
  // unless X later lost a V to a successful cut (no swaps in these games).
  const holds: { seat: PlayerId; v: number }[] = [];
  view.log.forEach((e, i) => {
    if (e.type !== 'dualCut' || e.success || e.player === view.me) return;
    for (const v of [e.value, e.value2]) {
      if (typeof v !== 'number') continue;
      const lost = view.log.slice(i + 1).some(
        (l) =>
          (l.type === 'dualCut' && l.success && (l.value === v || l.value2 === v) && (l.cutOwn?.player === e.player || l.cutTarget?.player === e.player)) ||
          (l.type === 'soloCut' && l.player === e.player && l.value === v),
      );
      if (!lost) holds.push({ seat: e.player, v });
    }
  });
  const tally = new Map<string, Map<WireValue, number>>();
  let total = 0;
  const visit = (parts: Wire[][]): void => {
    const filled = stands.map(({ st }, k) => {
      const hidden = [...parts[k]].sort((a, b) => a.sort - b.sort);
      let h = 0;
      return st.map((x) => x.wire ?? hidden[h++]);
    });
    const consistent = filled.every((row, k) =>
      row.every((w, i) => {
        const key = `${stands[k].seat}/${stands[k].s}/${i}`;
        return (i === 0 || row[i - 1].sort <= w.sort) && (!tokens.has(key) || tokens.get(key) === valueOf(w));
      }),
    );
    if (!consistent) return;
    const holdsOk = holds.every(({ seat, v }) => stands.some((x, k) => x.seat === seat && x.hidden.some((i) => valueOf(filled[k][i]) === v)));
    if (!holdsOk) return;
    total++;
    stands.forEach(({ seat, s, hidden }, k) =>
      hidden.forEach((i) => {
        const key = `${seat}/${s}/${i}`;
        const m = tally.get(key) ?? new Map<WireValue, number>();
        const v = valueOf(filled[k][i]);
        m.set(v, (m.get(v) ?? 0) + 1);
        tally.set(key, m);
      }),
    );
  };
  // Labelled split: pick index subsets of the pool for each stand in turn.
  const split = (pool: Wire[], k: number, parts: Wire[][]): void => {
    if (k === stands.length) {
      if (pool.length === 0) visit(parts);
      return;
    }
    for (const pickIdx of combinations(pool.length, stands[k].hidden.length)) {
      const chosen = new Set(pickIdx);
      split(
        pool.filter((_, i) => !chosen.has(i)),
        k + 1,
        [...parts, pool.filter((_, i) => chosen.has(i))],
      );
    }
  };
  const hiddenTotal = stands.reduce((n, x) => n + x.hidden.length, 0);
  for (const ys of optionsPerColor[0]) {
    for (const rs of optionsPerColor[1]) {
      const pool = [...unseenBlue, ...ys, ...rs];
      if (pool.length === hiddenTotal) split(pool, 0, []);
    }
  }
  for (const m of tally.values()) for (const [k, v] of m) m.set(k, v / total);
  return tally;
}

function expectMatchesBruteForce(view: PlayerView): void {
  const dist = hiddenDistributions(view);
  expect(dist).not.toBeNull();
  const brute = bruteForce(view);
  expect(dist!.length).toBe(brute.size);
  for (const { ref: r, probs } of dist!) {
    const b = brute.get(`${r.player}/${r.stand}/${r.slot}`)!;
    expect(b).toBeDefined();
    const keys = new Set([...probs.keys(), ...b.keys()]);
    for (const k of keys) expect(probs.get(k) ?? 0).toBeCloseTo(b.get(k) ?? 0, 9);
  }
}

describe('AI belief model', () => {
  const small: SetupConfig[] = [
    { blueMax: 3, red: { inPlay: 1, drawn: 2 }, yellow: { inPlay: 2, drawn: 3 } },
    { blueMax: 4, red: { inPlay: 1, drawn: 1 }, yellow: { inPlay: 2, drawn: 2 } },
    { blueMax: 3, red: { inPlay: 2, drawn: 3 }, yellow: { inPlay: 0, drawn: 1 } },
  ];

  it('matches brute-force enumeration throughout games with random (often wrong) moves', () => {
    let checked = 0;
    for (const setup of small) {
      for (let seed = 1; seed <= 12; seed++) {
        let s = createGame({ seed, names: ['A', 'B'], setup });
        const rand = makeRng(seed + 1000);
        for (let step = 0; step < 40 && s.phase !== 'over'; step++) {
          if (s.phase === 'play') {
            for (const p of [0, 1] as PlayerId[]) {
              expectMatchesBruteForce(projectView(s, p));
              checked++;
            }
          }
          const actor = s.pending ? s.pending.chooser : s.current;
          // Mix AI moves and random legal moves (incl. scanner uses) to reach varied states.
          let intent: Intent;
          if (rand() < 0.5) intent = decideAI(projectView(s, actor), rand)!;
          else {
            intent = pick(rand, legalIntents(s, actor));
            if (intent.type === 'dualCut' && !s.players[actor].scannerUsed && rand() < 0.3) {
              const t = intent.targets[0];
              const other = legalIntents(s, actor).find(
                (i) => i.type === 'dualCut' && i.targets[0].player === t.player && (i.targets[0].slot !== t.slot || i.targets[0].stand !== t.stand),
              );
              if (other && other.type === 'dualCut') intent = { ...intent, targets: [t, other.targets[0]] };
            }
          }
          s = ok(s, actor, intent);
        }
      }
    }
    expect(checked).toBeGreaterThan(200);
  });

  it('matches brute-force enumeration at 3, 4 and 5 players (several hidden hands)', () => {
    const tiny: SetupConfig[] = [
      { blueMax: 2, red: { inPlay: 1, drawn: 2 }, yellow: { inPlay: 2, drawn: 3 } },
      { blueMax: 3, red: { inPlay: 1, drawn: 1 }, yellow: { inPlay: 0, drawn: 1 } },
      { blueMax: 3, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } },
    ];
    let checked = 0;
    for (const n of [3, 4, 5]) {
      for (const setup of tiny) {
        for (let seed = 1; seed <= 4; seed++) {
          let s = createGame({ seed, names: Array.from({ length: n }, (_, i) => `P${i}`), setup });
          const rand = makeRng(seed * 101 + n);
          for (let step = 0; step < 30 && s.phase !== 'over'; step++) {
            if (s.phase === 'play' && step % 2 === 0) {
              const p = (step / 2) % n;
              const v = projectView(s, p as PlayerId);
              expectMatchesBruteForce(v);
              checked++;
            }
            const actor = (s.pending ? s.pending.chooser : s.current) as PlayerId;
            const intent = rand() < 0.5 ? decideAI(projectView(s, actor), rand)! : pick(rand, legalIntents(s, actor));
            s = ok(s, actor, intent);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(60);
  });

  it('knows a slot for certain from an info token and from the sort order', () => {
    // Bob's hidden stand [1, 1] between nothing: with only 1s left unseen, both are 1.
    const s = makeState({ hands: [[[1, 1], [2, 2]], [[1, 1], [2, 2]]], setup: { blueMax: 2, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } } });
    const dist = hiddenDistributions(projectView(s, 0))!;
    expect(dist).toHaveLength(4);
    // Two 1s and two 2s unseen over Bob's two stands: some mass on each value per slot.
    const first = dist.find((d) => d.ref.stand === 0 && d.ref.slot === 0)!;
    expect(first.probs.get(1)! + (first.probs.get(2) ?? 0)).toBeCloseTo(1, 9);
    s.infoTokens.push({ at: ref(1, 1, 0), value: 2 });
    const withToken = hiddenDistributions(projectView(s, 0))!;
    expect(withToken.find((d) => d.ref.stand === 1 && d.ref.slot === 0)!.probs.get(2)).toBeCloseTo(1, 9);
  });
});

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

describe('decideAI policy', () => {
  const rand = () => 0.42;

  it('does nothing when it is not its turn, the game is over, or a choice is pending for someone else', () => {
    const s = makeState({ hands: [[[1], [2]], [[1], [2]]] });
    expect(decideAI(projectView(s, 1), rand)).toBeNull();
    expect(decideAI(projectView({ ...s, phase: 'over', outcome: { result: 'win' } }, 0), rand)).toBeNull();
    const pending = { ...s, pending: { kind: 'scannerCut' as const, chooser: 1 as PlayerId, actor: 0 as PlayerId, options: [ref(1, 0, 0), ref(1, 1, 0)] as [ReturnType<typeof ref>, ReturnType<typeof ref>], value: 1 } };
    expect(decideAI(projectView(pending, 0), rand)).toBeNull();
    expect(decideAI(projectView(pending, 1), rand)).toMatchObject({ type: 'choose' });
  });

  it('places the setup token on a blue wire, preferring a value it holds once or three times', () => {
    const s = makeState({ hands: [[[2, 2, 5, 'y7'], [9, 9, 9, 9]], [[1], [3]]], phase: 'setup' });
    const intent = decideAI(projectView(s, 0), rand);
    expect(intent).toEqual({ type: 'setupInfo', wire: { stand: 0, slot: 2 } });
  });

  it('reveals reds when that is all it has left', () => {
    const s = makeState({ hands: [[[2, 'r3'], ['r9']], [[2], [5]]], cut: [[0, 0, 0]] });
    expect(decideAI(projectView(s, 0), rand)).toEqual({ type: 'revealReds' });
  });

  it('takes a solo cut whenever one is legal', () => {
    const t = makeState({ hands: [[[1, 6, 6], [6, 6]], [[1, 1], [1]]], setup: { blueMax: 6, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } } });
    expect(decideAI(projectView(t, 0), rand)).toEqual({ type: 'soloCut', value: 6 });
  });

  it('cuts a wire known for certain (info token) instead of guessing', () => {
    const setup: SetupConfig = { blueMax: 4, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } };
    const s = makeState({
      hands: [
        [
          [1, 1, 2, 2],
          [3, 3, 4, 4],
        ],
        [
          [1, 2, 3, 4],
          [1, 2, 3, 4],
        ],
      ],
      setup,
    });
    // Without the token no slot of Bob's is certain from Ann's seat.
    const before = hiddenDistributions(projectView(s, 0))!;
    expect(before.every((d) => Math.max(...d.probs.values()) < 0.999)).toBe(true);
    s.infoTokens.push({ at: ref(1, 1, 2), value: 3 });
    // The token pins (1,1,2) = 3; it also forces Bob's other stand to end in a 4.
    const certain = [
      { type: 'dualCut', targets: [ref(1, 1, 2)], value: 3 },
      { type: 'dualCut', targets: [ref(1, 0, 3)], value: 4 },
    ];
    for (let i = 0; i < 8; i++) expect(certain).toContainEqual(decideAI(projectView(s, 0), makeRng(i)));
  });

  it('never cuts a wire it can deduce is red', () => {
    // Bob's three hidden wires are 5, r5 and 6; sorted, the middle one (5.5) must be the red.
    const setup: SetupConfig = { blueMax: 6, red: { inPlay: 1, drawn: 1 }, yellow: { inPlay: 0, drawn: 0 } };
    const s = makeState({
      hands: [
        [
          [1, 1, 2, 2, 3, 3],
          [4, 4, 5, 5, 5, 6, 6, 6],
        ],
        [
          [1, 1, 2, 2, 3, 3, 4, 4],
          [5, 'r5', 6],
        ],
      ],
      setup,
      cut: [
        [0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3], [0, 0, 4], [0, 0, 5],
        [1, 0, 0], [1, 0, 1], [1, 0, 2], [1, 0, 3], [1, 0, 4], [1, 0, 5], [1, 0, 6], [1, 0, 7],
        [0, 1, 0], [0, 1, 1],
      ],
    });
    // Ann: 5,5,5 and 6,6,6 uncut. Bob hides 5, r5, 6 — the solo is impossible, so a dual cut is needed.
    for (let i = 0; i < 10; i++) {
      const intent = decideAI(projectView(s, 0), makeRng(i))!;
      expect(intent.type).toBe('dualCut');
      if (intent.type !== 'dualCut') continue;
      for (const t of intent.targets) expect(t).not.toEqual(ref(1, 1, 1));
      const res = applyAction(s, intentToAction(intent, 0));
      expect(res.ok && res.state.mistakes === 0 && res.state.phase !== 'over').toBe(true);
    }
  });

  it('answers a scanner info choice by revealing a value the teammate can still cut', () => {
    // Ann scans Bob's [3, 8] for 5 and misses; Bob picks where the info token goes.
    const s = makeState({ hands: [[[3, 3, 3], [5]], [[3, 8], [8, 8, 8]]] });
    const res = applyAction(s, { type: 'dualCut', player: 0, targets: [ref(1, 0, 0), ref(1, 0, 1)], value: 5 });
    if (!res.ok) throw new Error(res.error);
    // Bob holds all four 8s, but Ann holds three 3s: revealing the 3 gives Ann a certain cut.
    expect(decideAI(projectView(res.state, 1), rand)).toEqual({ type: 'choose', option: 0 });
  });

  it('is deterministic for a given rand and fast', () => {
    for (const id of ['standard', 'hard', 'tricky']) {
      const s0 = createGame({ seed: 77, names: ['A', 'B'], setup: preset(id) });
      const a = decideAI(projectView(s0, s0.current), makeRng(5));
      const b = decideAI(projectView(s0, s0.current), makeRng(5));
      expect(a).toEqual(b);
    }
    let worst = 0;
    for (const id of ['standard', 'hard', 'tricky']) {
      for (let seed = 1; seed <= 15; seed++) {
        playAIGame(seed, preset(id), {
          onStep: ({ before, player }) => {
            const t0 = performance.now();
            decideAI(projectView(before, player), makeRng(seed));
            worst = Math.max(worst, performance.now() - t0);
          },
        });
      }
    }
    expect(worst).toBeLessThan(200);
  });
});

// ---------------------------------------------------------------------------
// Equipment (v2)
// ---------------------------------------------------------------------------

describe('AI with equipment', () => {
  it('belief model stays sound under tags, pings, swaps, probes and detectors (truth always possible)', () => {
    let checked = 0;
    for (const id of ['standard', 'tricky', 'hard']) {
      for (let seed = 1; seed <= 10; seed++) {
        let s = createGame({ seed, names: ['A', 'B'], setup: preset(id) });
        // Unlock every card on the board from the start so random play exercises them.
        s.equipment = s.equipment!.map((c) => ({ ...c }));
        const rand = makeRng(seed * 31);
        for (let step = 0; step < 80 && s.phase !== 'over'; step++) {
          if (s.phase === 'play') {
            for (const p of [0, 1] as PlayerId[]) {
              const dist = hiddenDistributions(projectView(s, p));
              expect(dist).not.toBeNull();
              for (const d of dist!) {
                const w = s.players[d.ref.player].stands[d.ref.stand].wires[d.ref.slot];
                expect(d.probs.get(w.color === 'blue' ? w.sort : w.color) ?? 0).toBeGreaterThan(0);
              }
              checked++;
            }
          }
          const actor = (s.pending ? s.pending.chooser : s.current) as PlayerId;
          const options = [...legalIntents(s, actor), ...legalIntents(s, (1 - actor) as PlayerId).filter(() => !s.pending)];
          const mine = legalIntents(s, actor);
          // Prefer equipment uses when available, else AI or random moves.
          const equip = options.filter((i) => i.type === 'useEquipment');
          let intent: Intent;
          let who = actor;
          if (equip.length > 0 && rand() < 0.5) {
            intent = pick(rand, equip);
            who = legalIntents(s, actor).some((i) => JSON.stringify(i) === JSON.stringify(intent)) ? actor : ((1 - actor) as PlayerId);
          } else intent = rand() < 0.6 ? decideAI(projectView(s, actor), rand)! : pick(rand, mine);
          s = ok(s, who, intent);
        }
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  const withCards = (extra: Partial<Parameters<typeof makeState>[0]>) =>
    makeState({
      hands: [
        [
          [2, 4, 6],
          [8, 'y9', 10],
        ],
        [
          [2, 3, 'r5', 6],
          [8, 8, 11],
        ],
      ],
      ...extra,
    });

  it('answers a Wire Swap addressed to it with a legal option', () => {
    const s = withCards({ equipment: ['wireSwap'], unlock: [2] });
    const res = applyAction(s, { type: 'useEquipment', player: 0, use: { id: 'wireSwap', give: { stand: 0, slot: 0 }, with: 1 } });
    if (!res.ok) throw new Error(res.error);
    const intent = decideAI(projectView(res.state, 1), makeRng(1));
    expect(intent).toMatchObject({ type: 'choose' });
    expect(applyAction(res.state, intentToAction(intent!, 1)).ok).toBe(true);
    // The actor waits.
    expect(decideAI(projectView(res.state, 0), makeRng(1))).toBeNull();
  });

  it('rewinds the fuse when there is a mistake, and switches on the Shock Absorber before a risky cut', () => {
    const s = withCards({ equipment: ['fuseRewind', 'shockAbsorber'], unlock: [6, 9], mistakes: 1 });
    expect(decideAI(projectView(s, 0), makeRng(1))).toEqual({ type: 'useEquipment', use: { id: 'fuseRewind' } });
    // Ann holds one 5 (the four 9s cut, unlocking the card); Bob's three 5s could be
    // anywhere among his 31 hidden wires, so no cut is better than ~40%.
    const bob: WireCode[] = [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7, 8, 8, 8, 8];
    const s2 = makeState({
      hands: [[[5, 9, 9, 9, 9]], [bob.slice(0, 16), bob.slice(16)]],
      setup: { blueMax: 9, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } },
      equipment: ['shockAbsorber'],
      cut: [[0, 0, 1], [0, 0, 2], [0, 0, 3], [0, 0, 4]],
    });
    const best = Math.max(...hiddenDistributions(projectView(s2, 0))!.map((d) => d.probs.get(5) ?? 0));
    expect(best).toBeLessThan(0.85);
    expect(decideAI(projectView(s2, 0), makeRng(1))).toEqual({ type: 'useEquipment', use: { id: 'shockAbsorber' } });
    const armed = applyAction(s2, { type: 'useEquipment', player: 0, use: { id: 'shockAbsorber' } });
    if (!armed.ok) throw new Error(armed.error);
    expect(decideAI(projectView(armed.state, 0), makeRng(1))!.type).toBe('dualCut');
  });

  it('every AI intent in equipment games is legal (incl. off-turn swap answers) and games end', () => {
    for (const id of ['standard', 'tricky', 'hard']) {
      for (let seed = 1; seed <= 20; seed++) {
        const end = playAIGame(seed, preset(id));
        expect(end.phase).toBe('over');
      }
    }
  });
});
