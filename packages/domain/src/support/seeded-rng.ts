/**
 * Deterministic pseudo-random number generation (ADR-009).
 *
 * `Math.random()` is banned in the engine. Every draw, shuffle and seeded tie break
 * consumes one of these, initialised from `Tournament.drawSeed`. Consequences:
 *
 *   - the same tournament state always produces the same draw
 *   - a draw can be replayed in a test with no mocking
 *   - a disputed draw can be re-derived and explained
 *
 * The generator is `mulberry32`: small, fast, well-distributed for this purpose,
 * and trivially reproducible across platforms because it is pure 32-bit integer
 * arithmetic. This is not a cryptographic generator and must never be used as one.
 */
export interface SeededRng {
  /** The seed this generator was created from. Useful for audit and replay. */
  readonly seed: number;
  /** Next raw 32-bit unsigned integer. */
  nextUint32(): number;
  /** Next float in [0, 1). */
  nextFloat(): number;
  /** Next integer in [0, maxExclusive). Throws if maxExclusive < 1. */
  nextInt(maxExclusive: number): number;
  /** Returns a new shuffled array; the input is never mutated. */
  shuffle<T>(items: readonly T[]): T[];
  /** Derives an independent generator for a sub-purpose (e.g. a specific stage). */
  fork(label: string): SeededRng;
}

/**
 * FNV-1a, used to fold a string label into a 32-bit seed so that
 * `fork('stage-1')` is stable across runs and machines.
 */
export function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    // hash *= 16777619, expressed to stay inside 32-bit integer range
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Combines a numeric seed with a label into a new seed. Deterministic and
 * order-dependent, so `deriveSeed(1, 'a')` differs from `deriveSeed(1, 'b')`.
 */
export function deriveSeed(seed: number, label: string): number {
  const base = seed >>> 0;
  return (Math.imul(base ^ hashString(label), 0x01000193) >>> 0) ^ 0x9e3779b9;
}

export function createSeededRng(seed: number): SeededRng {
  if (!Number.isFinite(seed)) {
    throw new Error(`Seed must be a finite number, received ${String(seed)}`);
  }

  // Local, explicit state. Not global, not shared, not hidden.
  let state = seed >>> 0;
  const originalSeed = state;

  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };

  const nextFloat = (): number => nextUint32() / 0x100000000;

  const nextInt = (maxExclusive: number): number => {
    if (!Number.isInteger(maxExclusive) || maxExclusive < 1) {
      throw new Error(`nextInt requires a positive integer bound, received ${maxExclusive}`);
    }
    return Math.floor(nextFloat() * maxExclusive);
  };

  const shuffle = <T>(items: readonly T[]): T[] => {
    // Fisher-Yates, driven entirely by this generator.
    const result = [...items];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const j = nextInt(i + 1);
      const a = result[i] as T;
      const b = result[j] as T;
      result[i] = b;
      result[j] = a;
    }
    return result;
  };

  return {
    seed: originalSeed,
    nextUint32,
    nextFloat,
    nextInt,
    shuffle,
    fork: (label: string) => createSeededRng(deriveSeed(originalSeed, label)),
  };
}
