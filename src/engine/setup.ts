/**
 * Setup validation and wire-set building (R-setup-colored, R-deal).
 *
 * All randomness goes through a mulberry32 state that is threaded in and out
 * explicitly, so createGame stays deterministic for a given seed.
 */
import {
  BLUE_COPIES,
  BLUE_MAX,
  COLORED_KINDS,
  EQUIPMENT,
  standsFor,
  type ColorMarker,
  type EquipmentCard,
  type ColoredSpec,
  type PlayerId,
  type SetupConfig,
  type Wire,
} from './types';
import { nextRandom } from './rng';

/** Sort key of a wire kind: blue n → n, yellow k → k + 0.1, red k → k + 0.5. */
export function sortKey(color: Wire['color'], n: number): number {
  if (color === 'blue') return n;
  return n + (color === 'yellow' ? 0.1 : 0.5);
}

function isInt(x: unknown): x is number {
  return typeof x === 'number' && Number.isInteger(x);
}

function checkColored(name: string, spec: unknown): string | null {
  if (!spec || typeof spec !== 'object') return `${name}: missing.`;
  const { inPlay, drawn } = spec as ColoredSpec;
  if (!isInt(inPlay) || !isInt(drawn)) return `${name}: inPlay and drawn must be whole numbers.`;
  if (inPlay < 0 || drawn > COLORED_KINDS) return `${name}: need 0 ≤ inPlay ≤ drawn ≤ ${COLORED_KINDS}.`;
  if (inPlay > drawn) return `${name}: cannot have more wires in play (${inPlay}) than drawn (${drawn}).`;
  return null;
}

/** null when the setup is valid, otherwise a human-readable reason. */
export function validateSetup(cfg: SetupConfig): string | null {
  if (!cfg || typeof cfg !== 'object') return 'Setup is missing.';
  if (!isInt(cfg.blueMax) || cfg.blueMax < 1 || cfg.blueMax > BLUE_MAX) {
    return `Blue wires: the highest value must be a whole number from 1 to ${BLUE_MAX}.`;
  }
  const red = checkColored('Red wires', cfg.red);
  if (red) return red;
  const yellow = checkColored('Yellow wires', cfg.yellow);
  if (yellow) return yellow;
  if (cfg.yellow.inPlay % 2 !== 0) return 'Yellow wires: the number in play must be even (0, 2 or 4).';
  if (cfg.equipment !== undefined && typeof cfg.equipment !== 'boolean') return 'Equipment must be on or off.';
  return null;
}

/** Deep copy of a setup config (only the known fields; `equipment` only when set). */
export function cloneSetup(cfg: SetupConfig): SetupConfig {
  const copy: SetupConfig = {
    blueMax: cfg.blueMax,
    red: { inPlay: cfg.red.inPlay, drawn: cfg.red.drawn },
    yellow: { inPlay: cfg.yellow.inPlay, drawn: cfg.yellow.drawn },
  };
  if (cfg.equipment !== undefined) copy.equipment = cfg.equipment;
  return copy;
}

/** In-place Fisher–Yates shuffle driven by the threaded RNG state; returns the new state. */
export function shuffleInPlace<T>(items: T[], rng: number): number {
  let state = rng;
  for (let i = items.length - 1; i > 0; i--) {
    const [r, next] = nextRandom(state);
    state = next;
    const j = Math.min(i, Math.floor(r * (i + 1)));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return state;
}

/** Every blue wire for values 1..blueMax (BLUE_COPIES each), ascending. */
export function blueWires(blueMax: number): Wire[] {
  const wires: Wire[] = [];
  for (let n = 1; n <= blueMax; n++) for (let c = 0; c < BLUE_COPIES; c++) wires.push({ color: 'blue', sort: n });
  return wires;
}

export interface ColoredDraw {
  inPlay: Wire[];
  setAside: Wire[];
  markers: ColorMarker[];
  rng: number;
}

/**
 * R-setup-colored for one color: pick `drawn` distinct kinds out of 1..11,
 * make a marker for each (certain iff inPlay === drawn), shuffle the drawn
 * wires and keep `inPlay` of them; the rest are set aside.
 */
export function drawColored(color: 'red' | 'yellow', spec: ColoredSpec, rng: number): ColoredDraw {
  const kinds = Array.from({ length: COLORED_KINDS }, (_, i) => i + 1);
  let state = shuffleInPlace(kinds, rng);
  const drawn = kinds.slice(0, spec.drawn).map((k): Wire => ({ color, sort: sortKey(color, k) }));
  const certain = spec.inPlay === spec.drawn;
  const markers = drawn.map((w): ColorMarker => ({ color, sort: w.sort, certain })).sort((a, b) => a.sort - b.sort);
  state = shuffleInPlace(drawn, state);
  return { inPlay: drawn.slice(0, spec.inPlay), setAside: drawn.slice(spec.inPlay), markers, rng: state };
}

export interface WireSet {
  /** Every in-play wire (blue + kept red + kept yellow), unshuffled. */
  inPlay: Wire[];
  setAside: Wire[];
  /** Red and yellow markers, ascending by sort key. */
  markers: ColorMarker[];
  rng: number;
}

/** Builds the full in-play wire set for a (valid) setup. Red is drawn first, then yellow. */
export function buildWireSet(cfg: SetupConfig, rng: number): WireSet {
  const red = drawColored('red', cfg.red, rng);
  const yellow = drawColored('yellow', cfg.yellow, red.rng);
  return {
    inPlay: [...blueWires(cfg.blueMax), ...red.inPlay, ...yellow.inPlay],
    setAside: [...red.setAside, ...yellow.setAside],
    markers: [...red.markers, ...yellow.markers].sort((a, b) => a.sort - b.sort),
    rng: yellow.rng,
  };
}

/** Stand dealing order (R-deal): the captain's stands first, then each following seat clockwise. */
export function standOrder(playerCount: number, captain: PlayerId): { player: PlayerId; stand: number }[] {
  const order: { player: PlayerId; stand: number }[] = [];
  for (let i = 0; i < playerCount; i++) {
    const player = ((captain + i) % playerCount) as PlayerId;
    const n = standsFor(playerCount, player === captain);
    for (let s = 0; s < n; s++) order.push({ player, stand: s });
  }
  return order;
}

/**
 * R-deal: shuffle the in-play wires, deal them one at a time round-robin over
 * standOrder(), then sort each stand ascending. Returns stands[player][stand].
 */
export function dealWires(
  wires: Wire[],
  playerCount: number,
  captain: PlayerId,
  rng: number,
): { stands: Wire[][][]; rng: number } {
  const deck = wires.map((w) => ({ ...w }));
  const state = shuffleInPlace(deck, rng);
  const order = standOrder(playerCount, captain);
  const stands: Wire[][][] = Array.from({ length: playerCount }, (_, p) =>
    Array.from({ length: standsFor(playerCount, p === captain) }, () => [] as Wire[]),
  );
  deck.forEach((w, i) => {
    const { player, stand } = order[i % order.length];
    stands[player][stand].push(w);
  });
  for (const hand of stands) for (const stand of hand) stand.sort((a, b) => a.sort - b.sort);
  return { stands, rng: state };
}

/**
 * R-equipment: `count` distinct cards drawn at random from EQUIPMENT with
 * value <= blueMax (all of them if fewer qualify), listed by card value.
 */
export function drawEquipment(count: number, blueMax: number, rng: number): { cards: EquipmentCard[]; rng: number } {
  const eligible = EQUIPMENT.filter((d) => d.value <= blueMax).map((d) => ({ id: d.id, value: d.value }));
  const state = shuffleInPlace(eligible, rng);
  const cards = eligible
    .slice(0, Math.min(count, eligible.length))
    .sort((a, b) => a.value - b.value)
    .map((c): EquipmentCard => ({ id: c.id, value: c.value, used: false }));
  return { cards, rng: state };
}
