/**
 * Small deterministic PRNG (mulberry32). The engine keeps the generator's
 * 32-bit state inside GameState.rng so that applyAction stays a pure function:
 * it reads the state, draws, and writes the advanced state into the copy.
 */

/** Normalizes any numeric seed into a uint32 generator state. */
export function seedToState(seed: number): number {
  if (!Number.isFinite(seed)) return 0;
  // Fold in the fractional part too so seeds like Math.random() still vary.
  const int = Math.floor(seed);
  const frac = Math.floor((seed - int) * 0x100000000);
  return (int ^ frac) >>> 0;
}

/** One mulberry32 step: returns [value in [0, 1), next state]. */
export function nextRandom(state: number): [number, number] {
  const a = (state + 0x6d2b79f5) | 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return [value, a >>> 0];
}

/** Convenience stateful generator (used by AI seats and tests, not by the pure engine). */
export function makeRng(seed: number): () => number {
  let state = seedToState(seed);
  return () => {
    const [v, s] = nextRandom(state);
    state = s;
    return v;
  };
}

/** Uniform integer in [0, n). */
export function randInt(rand: () => number, n: number): number {
  return Math.min(n - 1, Math.floor(rand() * n));
}

/** Uniformly picks one element of a non-empty array. */
export function pick<T>(rand: () => number, items: readonly T[]): T {
  return items[randInt(rand, items.length)];
}
