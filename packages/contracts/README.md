# @tournament/contracts

Zod API contracts and DTOs shared by the Express API and the Next.js frontend.

**One runtime dependency: Zod.** No database types, no framework types, no ORM models, and no
tournament rules.

---

## 1. Purpose

This package is the wire contract. It is what makes *"validate once, trust everywhere"* real: the
browser form and the Express handler validate against **the same schema object**, so they cannot
drift (architecture.md §3.2).

It answers exactly three questions:

1. What shape is this request?
2. What shape is this response?
3. What does this error code mean, and what HTTP status does it carry?

It deliberately does **not** answer "is this tournament configuration playable" or "does 21-20 win
the set". Those are domain questions, and the engine is their only source of truth.

---

## 2. What Belongs Here, and What Does Not

| Concern | Home |
|---|---|
| Request/response shape, field types, ranges | **this package** |
| Enum membership on the wire | **this package** |
| Error code → HTTP status | **this package** |
| Payload coherence needing no tournament state | **this package** |
| Is this score a won set? | `@tournament/domain` |
| Does this configuration fit 16 teams? | `@tournament/domain` |
| Is this state transition legal? | `@tournament/domain` |
| Row shapes, foreign keys, indexes | `@tournament/database` (Phase 2B) |

The line is *"can it be decided from the payload alone?"* Set numbers must be contiguous from 1 —
that is checkable here. Whether set 3 should exist at all depends on `bestOf` and the current
score — that is the engine's call.

### Why not duplicate domain rules

Two implementations of one rule drift, and when they disagree the bug is invisible: the API accepts
what the engine rejects, or worse, the reverse. The contract stays deliberately permissive so that
there is exactly one place a tournament rule can live.

Concretely: `updateSetScoreRequestSchema` accepts `21-20`. It is a legal *shape*. The engine is what
rejects it as an unwon set, with `SET_NOT_WON`.

---

## 3. Structure

```
src/
├── common/
│   ├── primitives.ts    ids, slugs, timestamps, reasons, pagination
│   ├── envelope.ts      success / collection / error envelopes
│   └── type-assert.ts   compile-time drift guards (emits no runtime code)
├── enums.ts             Zod mirrors of the engine enums + drift guards
├── errors/
│   ├── codes.ts         domain + transport code unions
│   └── catalogue.ts     exhaustive code → HTTP status mapping
└── resources/
    ├── configuration.ts tournament configuration + validation plan
    ├── tournament.ts    tournaments and courts
    ├── category.ts      categories, format summary, champion
    ├── player.ts        directory, private-profile and snapshot projections
    ├── team.ts          teams, seeding, withdrawal plan
    ├── registration.ts  registration lifecycle
    ├── stage.ts         stages, draw, groups, memberships
    ├── match.ts         matches, sets, scorer commands, corrections
    ├── standings.ts     standings tables, ties, tie-break decisions
    ├── qualification.ts qualifiers, blocked results, warnings
    └── bracket.ts       bracket tree, slots, preview, generation
```

---

## 4. Drift Guards

The engine is a **type-only** dependency. Its enums and error codes are written out here so that
nothing couples the wire contract to the engine at runtime — and every one of those copies is
guarded at compile time.

```ts
type _AssertMatchStatus = Expect<Equals<MatchStatus, DomainMatchStatus>>;
type _AssertDomainCoverage = Expect<Equals<ContractDomainErrorCode, DomainErrorCode>>;
```

`Equals` is exact and symmetric, so **both** directions fail the build:

- the engine gains an error code the contract does not mirror
- the contract lists a code the engine does not define

The error catalogue adds a second, independent guard: it is typed
`Record<ApiErrorCode, ApiErrorMapping>`, so omitting a code is a typecheck failure that names the
missing key.

`tests/errors.test.ts` and `tests/enums.test.ts` then check the same things at runtime against the
engine's real exported values, which catches the case where a union is widened to `string`.

**Verified working:** removing one code from `DOMAIN_ERROR_CODES` produces two compiler errors —
the catalogue rejects the now-unknown key, and the equality assertion reports
`Type 'false' does not satisfy the constraint 'true'`.

---

## 5. Two Projections, Always

Public and admin responses are separate schemas, not one schema with optional fields. PII cannot
leak from a shape that has no field to leak into.

| Public | Admin |
|---|---|
| `teamMemberPlayerSchema` / `registrationPlayerSnapshotSchema` — event-time name, grade, club, city | `communityPlayerPrivateProfileSchema` — one community's email, phone, birth date, gender, notes (only to that community) |
| `playerDirectorySummarySchema` / `playerDirectoryDetailSchema` — shared directory identity (organisers only) | |
| `tournamentDetailSchema` | `adminTournamentDetailSchema` — adds `drawSeed`, `hasBeenReopened` |
| `categoryDetailSchema` — `formatSummary` prose | `adminCategoryDetailSchema` — full configuration document |

The draw seed is admin-only on purpose: publishing it would let anyone predict a draw before it runs.

Registrations have **no** public projection at all — they carry payment status and internal notes.

---

## 6. Error Contract

```ts
import { API_ERROR_CATALOGUE, httpStatusFor, mappingFor } from '@tournament/contracts';

httpStatusFor('SET_NOT_WON');                 // 422 — "not like that"
httpStatusFor('MATCH_ALREADY_COMPLETED');     // 409 — "not now"
mappingFor('STALE_REVISION').retryable;       // true
```

The 409/422 split follows api-design.md §7: **409 means the current state forbids it, 422 means
the payload violates a rule.** A tie the engine refuses to break is 409 with category
`NEEDS_DECISION` — the payload is fine, the engine simply will not guess.

Every mapping also carries a `category` and a `retryable` flag, so a client can decide whether an
unchanged retry could plausibly succeed without hard-coding status numbers.

---

## 7. Usage

```ts
import { createTournamentRequestSchema, errorResponseSchema } from '@tournament/contracts';

// Express handler
const parsed = createTournamentRequestSchema.safeParse(req.body);
if (!parsed.success) {
  return res.status(400).json({
    error: { code: 'VALIDATION_FAILED', message: 'Invalid request', details: parsed.error.format() },
    meta: { requestId },
  });
}

// The browser form validates against the same object.
```

---

## 8. Testing

```bash
npm test          # 242 tests
npm run typecheck # includes every compile-time drift guard
npm run lint      # includes the no-database / no-framework boundary
npm run build
```

Coverage is near-total; the only excluded file is `type-assert.ts`, which emits no runtime code.

---

## 9. Boundary Enforcement

Three independent mechanisms:

1. `dependencies` contains only `zod`
2. an ESLint `no-restricted-imports` rule rejects databases, frameworks and Node built-ins — and
   rejects a runtime (non-`type`) import of the engine
3. the built `dist/**/*.js` imports nothing but `zod`, which is checked after every build

---

## 10. Not in This Package

- Express routes, controllers, middleware (Phase 2C)
- Drizzle schema, repositories, migrations (Phase 2B)
- Socket.IO event payloads (Phase 4 — the contract shape is documented in api-design.md §9)
- Authentication and session handling
- `MatchEvent`, which is not implemented in V1
