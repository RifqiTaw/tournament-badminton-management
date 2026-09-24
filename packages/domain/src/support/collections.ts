/**
 * Small, explicit collection helpers.
 *
 * Deliberately minimal — the engine has no lodash and needs none. Everything here
 * is pure and returns new values; nothing mutates its input.
 */

/** A stable sort that never mutates its input. `Array.prototype.sort` is stable in ES2019+. */
export function sorted<T>(items: readonly T[], compare: (a: T, b: T) => number): T[] {
  return [...items].sort(compare);
}

/** Returns true when every element is distinct under `===`. */
export function allDistinct<T>(items: readonly T[]): boolean {
  return new Set(items).size === items.length;
}

/** All unordered pairs of a list, in a deterministic order. */
export function pairs<T>(items: readonly T[]): Array<readonly [T, T]> {
  const result: Array<readonly [T, T]> = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      result.push([items[i] as T, items[j] as T]);
    }
  }
  return result;
}

/** `true` when `value` is a power of two and at least 1. */
export function isPowerOfTwo(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && (value & (value - 1)) === 0;
}

/** Smallest power of two greater than or equal to `value`. */
export function nextPowerOfTwo(value: number): number {
  if (value <= 1) return 1;
  return 2 ** Math.ceil(Math.log2(value));
}

/**
 * Deep clone of plain configuration data.
 *
 * Written out rather than using `structuredClone` so the engine depends on no host
 * global. Configuration is plain JSON-shaped data — objects, arrays, primitives and
 * null — which is exactly what this handles.
 */
export function deepClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item: unknown) => deepClone(item)) as unknown as T;
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    result[key] = deepClone(item);
  }
  return result as T;
}
