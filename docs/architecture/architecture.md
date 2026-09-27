# System Architecture

> Status: Draft v1
> Scope: layers, boundaries, package structure, data flow, and the rules that keep the tournament
> engine independent.

---

## 1. Architectural Goal

> **The tournament engine is the product. Everything else is a delivery mechanism.**

Next.js, Express, PostgreSQL and Socket.IO are replaceable. The rules that decide who wins a group,
who qualifies, and who advances are not. The architecture exists to protect that asymmetry.

Practical test of success: **the entire engine test suite runs with no database, no server, no
browser, and no mocks, in under a second.** If that stops being true, a boundary has been violated.

---

## 2. Layers

```
+--------------------------------------------------------------+
|  PRESENTATION            Next.js / React / Tailwind / shadcn  |
|  - rendering, routing, forms, optimistic UI                   |
|  - NO tournament rules                                        |
+--------------------------------------------------------------+
                   | HTTP (REST /api/v1) + WebSocket (read-only)
                   v
+--------------------------------------------------------------+
|  API                     Express + TypeScript                 |
|  - auth, authorisation, request validation (Zod)              |
|  - HTTP <-> command mapping, error mapping, rate limiting     |
|  - NO tournament rules                                        |
+--------------------------------------------------------------+
                   | typed commands and queries
                   v
+--------------------------------------------------------------+
|  APPLICATION             use cases / orchestration            |
|  - transaction boundaries                                     |
|  - load aggregate -> call engine -> persist -> audit -> emit   |
|  - the ONLY layer that knows both engine and persistence      |
+--------------------------------------------------------------+
          |                                        |
          v                                        v
+---------------------------+      +---------------------------+
|  DOMAIN / ENGINE          |      |  PERSISTENCE              |
|  pure TypeScript          |      |  Drizzle + PostgreSQL     |
|  - draw, fixtures         |      |  - repositories           |
|  - scoring, standings     |      |  - mapping, transactions  |
|  - tie breakers           |      |  - NO tournament rules    |
|  - bracket + propagation  |      +---------------------------+
|  - state machines         |
|  - ZERO dependencies      |                    |
+---------------------------+                    v
                                    +---------------------------+
                                    |  REALTIME                 |
                                    |  Socket.IO (after commit) |
                                    |  - broadcast only         |
                                    +---------------------------+
```

The **dependency rule**: arrows point inward. Domain depends on nothing. Application depends on
domain. API depends on application. Nothing depends on presentation.

---

## 3. Package Structure

A pnpm/npm workspace monorepo. Boundaries are enforced by package manifests, not by convention —
a package simply cannot import what it does not declare as a dependency.

```
tournament-badminton-management/
├── apps/
│   ├── web/                  Next.js frontend
│   └── api/                  Express backend
├── packages/
│   ├── domain/               THE ENGINE — zero runtime dependencies
│   ├── contracts/            Zod schemas + shared types (the wire contract)
│   ├── database/             Drizzle schema, repositories, migrations
│   └── config/               shared tsconfig / eslint / vitest presets
└── docs/
```

### 3.1 `packages/domain` — the engine

```
domain/
├── src/
│   ├── entities/          types + invariant checks (Match, Team, Group, Bracket …)
│   ├── config/            configuration types + defaults
│   ├── scoring/           set/match win conditions, result-type contributions
│   ├── standings/         calculator + tie breaker registry
│   ├── draw/              group generation, seeding, snake distribution
│   ├── fixtures/          round-robin circle method
│   ├── knockout/          bracket construction, seeding, propagation
│   ├── qualification/     stage-to-stage resolution
│   ├── state/             state machines and transition tables
│   └── support/           Result type, DomainError, Clock, SeededRng
└── package.json           "dependencies": {}
```

**Hard rules**

- `"dependencies": {}` — empty. No Zod, no date library, no lodash.
- No `import` of anything from `apps/`, `database/`, or Node built-ins beyond types.
- No `Date.now()`, `Math.random()`, `crypto.randomUUID()`, `process.env`, `console`.
  Non-determinism arrives through injected `Clock` and `SeededRng`.
- Every exported function is pure: same input, same output, no side effects.
- Errors are returned as `Result<T, DomainError>`, not thrown.

Enforcement: an ESLint `no-restricted-imports` rule plus a dependency-boundary check in CI. A build
that violates it fails.

### 3.2 `packages/contracts`

Zod schemas and inferred TypeScript types shared by the frontend and the API: request/response
shapes, configuration schema, socket event shapes, error codes.

This package is what makes "validate once, trust everywhere" real — the browser form and the Express
handler validate against **the same schema object**, so they cannot drift.

It may depend on Zod. It may **not** depend on `domain` implementation (only on its exported types),
`database`, or either app.

### 3.3 `packages/database`

Drizzle schema, repository implementations, migrations, seed scripts, transaction helpers.

- Repositories expose domain-shaped types, not Drizzle row types — mapping happens here.
- Contains **no** tournament rules. A repository never decides who won.
- Owns transaction primitives (`withTransaction`, row locking helpers).

### 3.4 `apps/api`

```
api/
├── src/
│   ├── routes/v1/        thin HTTP handlers
│   ├── application/      use cases (the orchestration layer)
│   ├── middleware/       auth, validation, error mapping, request id
│   ├── realtime/         Socket.IO server, rooms, event publisher
│   └── server.ts
```

### 3.5 `apps/web`

```
web/
├── app/                  Next.js App Router
│   ├── (public)/         tournament, schedule, standings, bracket, live
│   ├── admin/            management surfaces
│   └── scorer/           scoring surfaces
├── components/           presentational + shadcn/ui
├── lib/                  api client, socket client, query hooks
└── ...
```

**Rule:** no file under `app/` or `components/` computes a standing, decides a set winner, or
determines qualification. The frontend renders what the API tells it. It may import *types* from
`contracts`, and it may import pure display helpers, but it never imports `domain` logic to
recompute results client-side.

---

## 4. Request Flow — Scorer Records a Set

The reference path through every layer.

```
1. SCORER UI (Next.js)
   User taps "21" for home in set 2.
   POST /api/v1/scorer/matches/{id}/sets/2
   { homeScore: 21, awayScore: 18, expectedRevision: 41 }

2. API (Express)
   - authenticate (JWT) -> user (identity only, no role)
   - authorise: user holds a `ScorerAssignment` for this match (or `OWNER`/`ADMIN` in the community
     that owns its tournament) — resolved fresh, never from the token
   - validate body with contracts schema
   - map to command: UpdateSetScoreCommand

3. APPLICATION (use case: updateSetScore)
   BEGIN TRANSACTION
     - load match + sets FOR UPDATE      (persistence)
     - check revision === expectedRevision, else 409 STALE_REVISION
     - engine.validateSetScore(21, 18, match.scoringRulesSnapshot)   (pure)
     - engine.isSetWon(...) -> true
     - engine.isMatchDecided(...) -> true (2-0)
     - apply: set completed, match completed, winner recorded
     - invalidate/recompute derived standings state for the group
     - if knockout: engine.propagateWinner(...) and persist slot + next match
     - bump match.revision -> 42
   COMMIT

4. REALTIME (planned after Phase 3; not implemented yet)
   publish set.completed  -> room match:{id}
   publish match.completed-> room tournament:{id}, category:{id}
   publish standings.updated -> room category:{id}

5. CLIENTS
   - live view applies the event if revision > local revision
   - public standings page updates in place
   - admin dashboard updates the match list
```

Note what each layer did **not** do. The API did not decide the set was won. The application layer
did not implement a rule. The engine did not touch the database. The socket layer did not compute
anything.

---

## 5. Realtime Architecture

This is the planned post-Phase-3 architecture. The current system is HTTP-only and does not yet
start Socket.IO or publish events. MatchEvent storage is likewise deferred, so exact undo remains a
future extension.

```
  SCORER (browser)
      |
      | HTTP POST (writes only)
      v
  +-----------------+
  |  Express API    |
  |  + Application  |
  +-----------------+
      |
      | transaction
      v
  +-----------------+
  |   PostgreSQL    |   <-- single source of truth
  +-----------------+
      |
      | on commit
      v
  +-----------------+
  |  EventPublisher |
  +-----------------+
      |
      v
  +-----------------+
  |  Socket.IO      |
  +-----------------+
      |
      +--> room tournament:{id}  --> PUBLIC scoreboard, schedule
      +--> room category:{id}    --> standings, bracket views
      +--> room match:{id}       --> live match detail
      +--> room admin:{id}       --> admin dashboard (authorised)
```

**Invariants**

1. Writes travel over HTTP. Sockets are server-to-client only. One write path, one validation path,
   one audit path.
2. Events publish **after commit**. A rolled-back transaction broadcasts nothing.
3. Every event carries a `revision`. Clients apply forward, ignore stale, and refetch on a gap.
4. A client that never receives an event and simply reloads gets correct state. Realtime is an
   optimisation, not a requirement for correctness.
5. Public rooms never carry PII.

V1 runs a single Socket.IO instance with in-memory rooms. Horizontal scaling requires the Redis
adapter — noted in [decisions.md](decisions.md) as a known future step, deliberately deferred.

---

## 6. Boundaries in Detail

### Frontend ↔ API

- REST over `/api/v1`, JSON only.
- Shared Zod schemas from `contracts` — no hand-written duplicate types.
- The frontend holds **no** authoritative tournament state. Server data is cached (TanStack Query)
  and invalidated by socket events.
- Optimistic UI is permitted for scorer point entry, but the server response is authoritative and
  always wins.

### API ↔ Application

- The API layer builds a typed command object and calls exactly one use case.
- Handlers are thin: authenticate, validate, call, map result to HTTP. A handler with an `if` about
  tournament rules is a defect.
- `DomainError` maps to HTTP centrally in one error middleware — not per route.

### Application ↔ Domain

- The application loads plain data, calls pure functions, and persists the result.
- The engine is never given a repository, a connection, or a transaction handle.
- Non-determinism is injected: `{ clock, rng, actor }`.

### Application ↔ Persistence

- Access is through repository interfaces, so the engine's collaborators are substitutable.
- Transaction boundaries are owned here — never in a repository, never in a route.
- One use case = one transaction. Derived recomputation happens inside it.

### Persistence ↔ Database

- Drizzle for typed queries and migrations.
- Constraints that protect invariants live in the database too (see
  [database-design.md](../database/database-design.md)) — application checks are the first line of
  defence, not the only one.

### Multi-Community Tenancy

- **`Community` is the tenant boundary. `Tournament` is a competition container that belongs to
  exactly one community.** Everything below a tournament (category, stage, match, court, team,
  registration, ...) belongs to that tournament's community transitively — it is not re-declared at
  every level. `Player` is the one deliberate exception: it carries `communityId` directly because it
  has no tournament to derive tenancy from and carries PII that must not leak across tenants.
- Authority is never global. A `User` is identity only; a `CommunityMembership` grants a role
  (`OWNER`/`ADMIN`/`MEMBER`) scoped to one community, and the same user can hold different roles in
  different communities simultaneously. Scoring authority is separate again: a `ScorerAssignment`
  grants access to a specific tournament/category/court, independent of community role.
- Every protected admin operation resolves **resource → tournament → community → the caller's
  membership in that community → required role**, fresh, on every request
  (`apps/api/src/application/tenant-access.ts`). A community id supplied by the client (e.g. creating
  a tournament) is verified against the caller's own membership before being trusted — never used
  at face value.
- The domain engine (`packages/domain`) has zero knowledge of any of this. It reasons about
  tournaments, teams and matches by id; ownership, tenancy and authorization are entirely an
  application/API-layer concern, resolved before the engine is ever called.
- Realtime rooms (`tournament:{id}`, `category:{id}`, `match:{id}`) are unchanged in shape, but
  subscribing to a protected one now requires the same tenant-authorization resolution as the
  equivalent HTTP route — a member of community A can never join a room that only exposes
  community B's non-public data.

---

## 7. Where Logic Is Allowed to Live

| Logic | Correct home | Never in |
|---|---|---|
| Is this set won? | `domain/scoring` | React, route handler, SQL |
| Who leads the group? | `domain/standings` | a SQL `ORDER BY`, a React `useMemo` |
| Tie breaker order | configuration, applied by `domain/standings` | conditionals in code |
| Who qualifies? | `domain/qualification` | the admin UI |
| Where does the winner go? | `domain/knockout` | a database trigger |
| May this user score? | API authorisation middleware | the engine |
| Which community owns this resource? / may this user act on it? | `tenant-access.ts`, resolved per request | the frontend, a cached token claim |
| Is the payload well-formed? | `contracts` Zod schema | ad-hoc checks in a handler |
| Transaction scope | application use case | repository, route |
| When to broadcast | application, after commit | engine, repository |
| How to format "21-18" | frontend | engine |

---

## 8. Error Model

The engine returns `Result<T, DomainError>`; it does not throw for expected failures.

```ts
DomainError = {
  code: string          // stable, machine-readable: 'SET_NOT_WON'
  message: string       // human-readable
  details?: unknown     // structured context (e.g. the tied teams)
}
```

Mapping at the API edge:

| Domain error class | HTTP |
|---|---|
| Validation / malformed input | 400 |
| Unauthenticated | 401 |
| Not permitted for this role or assignment | 403 |
| Entity not found | 404 |
| Illegal state transition, stale revision, locked config | 409 |
| Rule violation (e.g. `SET_NOT_WON`) | 422 |
| Unexpected | 500 |

Error codes are defined in `contracts` so the frontend can branch on them without string matching
on messages.

---

## 9. Testing Strategy

| Level | Tool | Target | Speed |
|---|---|---|---|
| Unit | Vitest | `packages/domain` — every rule, every tie breaker, every transition | ms, no I/O |
| Property | Vitest + fast-check | invariants across random legal configurations | fast |
| Integration | Vitest + Docker PostgreSQL | repositories, use cases, transactions, constraints | seconds |
| Contract | Vitest | API responses against `contracts` schemas | fast |
| E2E | Playwright | full journeys: registration → draw → group → standings → knockout → champion | slow, few |

The engine's coverage target is **near-total** — it is pure, so there is no excuse. Coverage
elsewhere is pragmatic.

**Golden-path E2E:** run the default example configuration end to end (16 teams, 4 groups, top 2,
bracket of 8, best of 3 to 21) with deterministic seeds, and assert the champion. This single test
exercises every layer and catches boundary regressions that unit tests cannot.

---

## 10. Cross-Cutting Concerns

| Concern | Approach |
|---|---|
| **Auth** | JWT access tokens carry identity only, never a role (multi-community migration). `Community` is the tenant boundary: authority is granted per community via `CommunityMembership` (`OWNER`/`ADMIN`/`MEMBER`), resolved fresh per request against the community that owns the specific resource — never cached on the token, never trusted from client-supplied input. There is no global admin or scorer role. Scorer authority is scoped by `ScorerAssignment` (per tournament/category/court) or by holding `OWNER`/`ADMIN` in the assignment's community. Public endpoints remain unauthenticated. See `apps/api/src/application/tenant-access.ts`. |
| **Validation** | Zod at the edge, invariants in the engine, constraints in the database. Three layers, deliberately. |
| **Idempotency** | Mutating scorer endpoints accept `expectedRevision`; correction endpoints accept an `Idempotency-Key`. |
| **Logging** | Structured JSON with `requestId`, correlated with `AuditLogEntry.requestId`. |
| **Config** | Environment variables validated with Zod at boot; the process refuses to start on an invalid config. |
| **Time** | All timestamps stored UTC (`timestamptz`); display timezone comes from `Tournament.timezone`. The engine receives time via injected `Clock`. |
| **IDs** | UUID v7 — sortable by creation time, generated at the application layer, injected into the engine when needed. |

---

## 11. Deployment Shape (planned, not implemented)

```
Vercel                Railway
+-----------+         +------------------------+
| Next.js   | ---->   | Express + Socket.IO    |
| (web)     |  HTTPS  |                        |
+-----------+   WSS   +------------------------+
                                |
                                v
                      +------------------------+
                      | PostgreSQL (Railway)   |
                      +------------------------+

Local development: Docker Compose PostgreSQL + both apps run locally.
```

Notes for later: Vercel cannot host the Socket.IO server (it needs long-lived connections), which is
why the API and realtime server are colocated on Railway. CORS and WSS origins will need explicit
configuration. **None of this is implemented in this phase.**

---

## 12. Architectural Risks

| Risk | Mitigation |
|---|---|
| Rules leak into React because it is convenient | CI dependency boundaries; the frontend cannot import `domain` logic; code review checklist |
| Derived data drifts from matches | Standings/bracket are recomputable; verification against a fresh computation on stage completion |
| Two scorers on one match | Row locking + `expectedRevision`; `409` on conflict |
| Socket.IO cannot scale past one instance | Accepted for V1; Redis adapter is a known, scoped future change |
| Monorepo overhead for a small team | Only four packages; shared tooling in `packages/config` |
| Config flexibility becomes unbounded | Only the documented options are supported; Tier 2 validation rejects incoherent combinations early |
