import { describe, it, expect } from 'vitest';
import { applyAction, legalIntents } from '../../src/engine/game';
import { projectView } from '../../src/engine/view';
import { decideAI } from '../../src/engine/ai';
import type { Action, GameState, PlayerId } from '../../src/engine/types';
import {
  act,
  actor,
  buildState,
  choose,
  clone,
  cutCount,
  deepFreeze,
  dual,
  finishSetup,
  isCut,
  mulberry32,
  newGame,
  playRandom,
  ref,
  reveal,
  seats,
  setupInfo,
  solo,
  wireAt,
  withPlayer,
} from './helpers';

const PRESET_IDS = ['training', 'standard', 'tricky', 'hard'];

describe('R-purity applyAction never mutates its input', () => {
  const base = () =>
    buildState({
      stands: [
        [['2', '5', '5'], ['y3', '8', 'r9']],
        [['1', '5', '5'], ['7', '8', 'r8']],
      ],
    });

  const cases: [string, () => GameState, Action][] = [
    ['successful dual cut', base, dual(0, [ref(1, 0, 1)], 5)],
    ['failed dual cut', base, dual(0, [ref(1, 0, 0)], 5)],
    ['explosion', base, dual(0, [ref(1, 1, 2)], 5)],
    ['scanner → pending', base, dual(0, [ref(1, 0, 1), ref(1, 0, 2)], 5)],
    ['scanner one red', base, dual(0, [ref(1, 0, 0), ref(1, 1, 2)], 5)],
    ['choose', () => act(base(), dual(0, [ref(1, 0, 1), ref(1, 0, 2)], 5)), choose(1, 0)],
    ['solo cut', () => buildState({ stands: [[['5', '5'], ['5', '5']], [['1'], ['2']]] }), solo(0, 5)],
    ['reveal', () => buildState({ stands: [[['r1'], ['r2']], [['1'], ['2']]] }), reveal(0)],
    ['setup token', () => newGame({ seed: 3, captain: 0 }), setupInfo(0, 0, 0)],
    ['rejected action', base, solo(1, 5)],
  ];
  for (const [label, make, action] of cases) {
    it(`R-purity ${label}: a deep-frozen input is accepted and left unchanged`, () => {
      const s = make();
      const before = JSON.stringify(s);
      deepFreeze(s);
      const r = applyAction(s, action);
      expect(JSON.stringify(s)).toBe(before);
      if (r.ok) expect(r.state).not.toBe(s);
    });
  }

  it('R-purity a result state does not share mutable parts with the input', () => {
    const s = base();
    const r = applyAction(s, dual(0, [ref(1, 0, 1)], 5));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state.players[1].stands[0].cut).not.toBe(s.players[1].stands[0].cut);
      expect(r.state.log).not.toBe(s.log);
    }
  });

  it('R-purity random play over frozen states never throws or mutates', () => {
    for (const seed of [1, 2, 3]) {
      playRandom(finishSetup(newGame({ seed, preset: 'hard' })), mulberry32(seed), 300, (_prev, _a, next) => {
        deepFreeze(next);
      });
    }
  });
});

describe('R-errors / R-precedence', () => {
  const play = () =>
    buildState({
      stands: [
        [['2', '5', '5'], ['y3', '8', 'r9']],
        [['1', '5*', '5'], ['7', '8', 'r8']],
      ],
    });
  const pending = () => act(play(), dual(0, [ref(1, 0, 0), ref(1, 1, 0)], 5));

  it('R-errors every RuleErrorCode is returned where it applies', () => {
    const over = act(play(), dual(0, [ref(1, 1, 2)], 5));
    const setup = buildState({ phase: 'setup', stands: [[['2', 'y3'], ['8']], [['1'], ['7']]] });
    const cases: [GameState, Action, string][] = [
      [over, solo(0, 5), 'GAME_OVER'],
      [play(), solo(1, 5), 'NOT_YOUR_TURN'],
      [setup, solo(0, 2), 'WRONG_PHASE'],
      [pending(), solo(0, 5), 'PENDING_CHOICE'],
      [play(), choose(0, 0), 'NO_PENDING_CHOICE'],
      [play(), solo(3, 5), 'UNKNOWN_PLAYER'],
      [play(), dual(0, [ref(1, 5, 0)], 5), 'BAD_REF'],
      [play(), dual(0, [ref(1, 0, 1)], 5), 'ALREADY_CUT'],
      [setup, setupInfo(0, 0, 1), 'NOT_BLUE'],
      [play(), dual(0, [ref(0, 0, 0)], 5), 'BAD_TARGET'],
      [play(), dual(0, [ref(1, 0, 0)], 'red' as unknown as number), 'BAD_VALUE'],
      [play(), dual(0, [ref(1, 0, 0)], 7), 'VALUE_NOT_IN_HAND'],
      [buildState({ stands: play().players.map(() => [['5'], ['6']]), scannerUsed: [0] }), dual(0, [ref(1, 0, 0), ref(1, 1, 0)], 5), 'SCANNER_USED'],
      [play(), solo(0, 5), 'SOLO_NOT_ALLOWED'],
      [play(), reveal(0), 'NOT_ALL_RED'],
    ];
    const seen = new Set<string>();
    for (const [s, a, code] of cases) {
      const r = applyAction(s, a);
      expect(r.ok, `${code}: ${JSON.stringify(a)}`).toBe(false);
      if (!r.ok) {
        expect(r.code, JSON.stringify(a)).toBe(code);
        seen.add(r.code);
      }
    }
    expect(seen.size).toBe(15);
  });

  it('R-precedence UNKNOWN_PLAYER comes before pending/turn/phase checks', () => {
    const r = applyAction(pending(), solo(4, 5));
    expect(r.ok ? null : r.code).toBe('UNKNOWN_PLAYER');
  });

  it('R-precedence PENDING_CHOICE comes before turn and phase checks', () => {
    const r = applyAction(pending(), reveal(1));
    expect(r.ok ? null : r.code).toBe('PENDING_CHOICE');
  });

  it('R-precedence NO_PENDING_CHOICE comes before the turn check', () => {
    const r = applyAction(play(), choose(1, 0));
    expect(r.ok ? null : r.code).toBe('NO_PENDING_CHOICE');
  });

  it('R-precedence a turn action off-turn is NOT_YOUR_TURN even if its arguments are also bad', () => {
    const r = applyAction(play(), dual(1, [ref(1, 0, 0)], 'red' as unknown as number));
    expect(r.ok ? null : r.code).toBe('NOT_YOUR_TURN');
  });
});

describe('R-determinism', () => {
  it('R-determinism the same actions from the same game give the same states', () => {
    for (const id of PRESET_IDS) {
      const a = playRandom(finishSetup(newGame({ seed: 21, preset: id })), mulberry32(5));
      const b = playRandom(finishSetup(newGame({ seed: 21, preset: id })), mulberry32(5));
      expect(b).toEqual(a);
    }
  });
});

describe('R-legal legal intents', () => {
  it('R-legal every listed intent is accepted, only the actor has intents, and games always reach an end', () => {
    for (const n of [2, 3, 4, 5]) {
      for (const id of PRESET_IDS) {
        for (const seed of [1, 2]) {
          let s = finishSetup(newGame({ seed, players: n, preset: id }));
          let steps = 0;
          const rand = mulberry32(seed * 97 + n);
          while (s.phase !== 'over') {
            expect(steps++).toBeLessThan(500);
            const p = actor(s);
            // off-turn seats get no turn actions (anytime equipment at most, R-eq-timing)
            for (const q of seats(n)) if (q !== p) expect(legalIntents(s, q).filter((i) => i.type !== 'useEquipment')).toEqual([]);
            const intents = legalIntents(s, p);
            expect(intents.length).toBeGreaterThan(0);
            if (steps % 7 === 0) {
              for (const q of seats(n)) {
                if (q === p) continue;
                for (const i of legalIntents(s, q)) expect(applyAction(s, withPlayer(i, q)).ok, JSON.stringify(i)).toBe(true);
              }
            }
            if (steps % 5 === 0) {
              for (const i of intents) {
                const r = applyAction(s, withPlayer(i, p));
                expect(r.ok, JSON.stringify(i)).toBe(true);
              }
            }
            s = playRandom(s, rand, 1);
          }
          expect(s.outcome).not.toBeNull();
        }
      }
    }
  });

  it('R-legal invariants through random play: positions fixed (except Wire Swap), cuts only grow, tokens never on red, detonator below limit while playing', () => {
    for (const seed of [4, 5, 6, 7]) {
      const start = finishSetup(newGame({ seed, players: 2, preset: 'hard' }));
      playRandom(start, mulberry32(seed), 500, (prev, a, next) => {
        const swapped = a.type === 'choose' && prev.pending?.kind === 'swapGive';
        expect(cutCount(next)).toBeGreaterThanOrEqual(cutCount(prev));
        if (!swapped) {
          expect(next.players.map((p) => p.stands.map((st) => st.wires))).toEqual(prev.players.map((p) => p.stands.map((st) => st.wires)));
          prev.players.forEach((p, pi) =>
            p.stands.forEach((st, si) => st.cut.forEach((c, i) => c && expect(isCut(next, ref(pi, si, i))).toBe(true))),
          );
        }
        for (const t of next.infoTokens) {
          const w = wireAt(next, t.at);
          expect(w.color).not.toBe('red');
          expect(t.value).toBe(w.color === 'yellow' ? 'yellow' : w.sort);
        }
        if (next.phase !== 'over') expect(next.mistakes).toBeLessThan(2);
        const rewind = a.type === 'useEquipment' && a.use.id === 'fuseRewind';
        expect(next.mistakes).toBeGreaterThanOrEqual(prev.mistakes - (rewind ? 1 : 0));
      });
    }
  });
});

describe('R-ai the AI decides from its view only and plays legally', () => {
  function aiGame(seed: number, preset: string, n = 2): GameState {
    let s = newGame({ seed, players: n, preset });
    const rand = mulberry32(seed + 1000);
    for (let steps = 0; s.phase !== 'over'; steps++) {
      expect(steps).toBeLessThan(600);
      const p = actor(s);
      for (const q of seats(n)) {
        if (q === p) continue;
        // off-turn: nothing, or an anytime equipment use that is legal (R-eq-timing)
        const off = decideAI(deepFreeze(projectView(s, q)), rand);
        if (off !== null) {
          expect(off.type).toBe('useEquipment');
          const r = applyAction(s, withPlayer(off, q));
          expect(r.ok, `off-turn AI intent ${JSON.stringify(off)} refused: ${r.ok ? '' : r.code}`).toBe(true);
        }
      }
      const view = deepFreeze(projectView(s, p));
      const intent = decideAI(view, rand);
      expect(intent, `AI seat ${p} returned null in phase ${s.phase}`).not.toBeNull();
      const r = applyAction(s, withPlayer(intent!, p));
      expect(r.ok, `AI intent ${JSON.stringify(intent)} refused: ${r.ok ? '' : r.code}`).toBe(true);
      if (r.ok) s = r.state;
    }
    return s;
  }

  for (const id of PRESET_IDS) {
    it(`R-ai [${id}] AI-vs-AI games run to the end with only legal intents`, () => {
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const s = aiGame(seed, id);
        expect(s.outcome).not.toBeNull();
      }
    });
  }

  it('R-ai works for 3–5 players too', () => {
    for (const n of [3, 4, 5]) aiGame(9, 'standard', n);
  });

  it('R-ai returns null once the game is over', () => {
    const over = act(buildState({ stands: [[['5'], ['8']], [['r5'], ['8']]] }), dual(0, [ref(1, 0, 0)], 5));
    for (const p of [0, 1] as PlayerId[]) expect(decideAI(projectView(over, p), mulberry32(1))).toBeNull();
  });

  it('R-ai answers a pending choice addressed to it, off-turn', () => {
    const s = act(buildState({ stands: [[['2', '5'], ['8']], [['5', '5'], ['9']]] }), dual(0, [ref(1, 0, 0), ref(1, 0, 1)], 5));
    const intent = decideAI(projectView(s, 1), mulberry32(2));
    expect(intent?.type).toBe('choose');
    expect(decideAI(projectView(s, 0), mulberry32(2))).toBeNull();
  });

  it('R-ai places its opening token on a blue wire in setup', () => {
    const s = newGame({ seed: 8, captain: 1 });
    const intent = decideAI(projectView(s, 1), mulberry32(3));
    expect(intent?.type).toBe('setupInfo');
    expect(applyAction(s, withPlayer(intent!, 1)).ok).toBe(true);
  });

  it('R-ai a hidden-information swap that keeps the view identical yields the same decision', () => {
    const a = finishSetup(newGame({ seed: 12, preset: 'standard', captain: 0 }));
    const b = clone(a);
    b.seed = 1;
    b.rng = 2;
    b.setAside = [];
    const va = projectView(a, 0);
    const vb = projectView(b, 0);
    expect(vb).toEqual(va);
    expect(decideAI(vb, mulberry32(7))).toEqual(decideAI(va, mulberry32(7)));
  });
});
