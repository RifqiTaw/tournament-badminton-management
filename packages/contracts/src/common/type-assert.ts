/**
 * Compile-time assertion helpers.
 *
 * These exist so that a drift between a contract schema and the domain type it
 * mirrors becomes a **typecheck failure**, not a runtime surprise discovered in
 * production. They emit no runtime code.
 *
 * Usage:
 *
 * ```ts
 * type _Check = Expect<Equals<z.infer<typeof matchStatusSchema>, DomainMatchStatus>>;
 * ```
 *
 * If someone adds a value to a domain enum without updating the contract, the
 * corresponding `_Check` stops compiling and `npm run typecheck` fails.
 */

/**
 * Exact type equality.
 *
 * Uses the conditional-type identity trick rather than mutual assignability, so
 * `Equals<'A' | 'B', string>` is correctly `false` — plain `extends` checks would
 * wrongly accept a widened type.
 */
export type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Compiles only when `T` is exactly `true`. */
export type Expect<T extends true> = T;

/** Compiles only when `A` is assignable to `B`. Looser than `Equals`. */
export type Extends<A, B> = A extends B ? true : false;

/**
 * Compiles only when `Union` has no member outside `Allowed`.
 *
 * Used for the error catalogue: it proves the API catalogue covers every domain
 * error code, and names the offenders in the compiler message when it does not.
 */
export type NoExtraMembers<Union, Allowed> = Exclude<Union, Allowed> extends never
  ? true
  : ['Unmapped members:', Exclude<Union, Allowed>];
