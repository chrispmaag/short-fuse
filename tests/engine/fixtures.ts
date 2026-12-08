/** Hand-built game states for targeted rule tests. */
import { createGame } from '../../src/engine/game';
import { sortKey } from '../../src/engine/setup';
import { EQUIPMENT, type ColorMarker, type EquipmentId, type GameState, type PlayerId, type SetupConfig, type Wire } from '../../src/engine/types';

/** Wire shorthand: 5 → blue 5, 'y3' → yellow kind 3 (sort 3.1), 'r7' → red kind 7 (sort 7.5). */
export type WireCode = number | `y${number}` | `r${number}`;

export function W(code: WireCode): Wire {
  if (typeof code === 'number') return { color: 'blue', sort: code };
  const k = Number(code.slice(1));
  return code[0] === 'y' ? { color: 'yellow', sort: sortKey('yellow', k) } : { color: 'red', sort: sortKey('red', k) };
}

export interface Layout {
  /** hands[player][stand] = wire codes, in ascending order. */
  hands: WireCode[][][];
  setup?: SetupConfig;
  captain?: PlayerId;
  current?: PlayerId;
  phase?: GameState['phase'];
  mistakes?: number;
  /** Positions already cut: [player, stand, slot]. */
  cut?: [number, number, number][];
  /** Equipment cards on the board (unused). */
  equipment?: EquipmentId[];
  /**
   * Unlock these card values: two cut blue wires of each value are put on an
   * extra stand appended to the LAST seat (so other stand/slot indices are unchanged).
   */
  unlock?: number[];
}

/**
 * A state with exactly the given hands. Defaults: phase 'play', turn 1,
 * captain 0, current = captain, setup derived from the colored wires present
 * (all markers certain). Validation is bypassed, so hands need not be a full set.
 */
export function makeState(layout: Layout): GameState {
  const n = layout.hands.length;
  const captain = layout.captain ?? 0;
  const wires = layout.hands.map((hand) => hand.map((stand) => stand.map(W)));
  for (const hand of wires)
    for (const stand of hand)
      for (let i = 1; i < stand.length; i++)
        if (stand[i].sort < stand[i - 1].sort) throw new Error('fixture stands must be ascending');
  const all = wires.flat(2);
  const count = (c: Wire['color']): number => all.filter((w) => w.color === c).length;
  const setup: SetupConfig = layout.setup ?? {
    blueMax: 12,
    red: { inPlay: count('red'), drawn: count('red') },
    yellow: { inPlay: count('yellow'), drawn: count('yellow') },
  };
  const markers: ColorMarker[] = all
    .filter((w): w is Wire & { color: 'red' | 'yellow' } => w.color !== 'blue')
    .map((w) => ({ color: w.color, sort: w.sort, certain: true }))
    .sort((a, b) => a.sort - b.sort);
  const base = createGame({
    seed: 1,
    names: Array.from({ length: n }, (_, i) => ['Ann', 'Bob', 'Cat', 'Dan', 'Eve'][i]),
    setup: { blueMax: 12, red: { inPlay: 0, drawn: 0 }, yellow: { inPlay: 0, drawn: 0 } },
    captain,
  });
  const state: GameState = {
    ...base,
    setup,
    players: base.players.map((p, i) => ({
      ...p,
      stands: wires[i].map((stand) => ({ wires: stand, cut: stand.map(() => false) })),
    })),
    captain,
    current: layout.current ?? captain,
    phase: layout.phase ?? 'play',
    turn: (layout.phase ?? 'play') === 'setup' ? 0 : 1,
    mistakes: layout.mistakes ?? 0,
    markers,
    setAside: [],
  };
  for (const [p, s, i] of layout.cut ?? []) state.players[p].stands[s].cut[i] = true;
  state.equipment = (layout.equipment ?? []).map((id) => ({ id, value: EQUIPMENT.find((d) => d.id === id)!.value, used: false }));
  state.labels = [];
  state.stabilized = false;
  if (layout.unlock?.length) {
    const wires = [...layout.unlock, ...layout.unlock].sort((a, b) => a - b).map((v) => W(v));
    state.players[n - 1].stands.push({ wires, cut: wires.map(() => true) });
  }
  return state;
}

export const ref = (player: number, stand: number, slot: number): { player: PlayerId; stand: number; slot: number } => ({
  player: player as PlayerId,
  stand,
  slot,
});
