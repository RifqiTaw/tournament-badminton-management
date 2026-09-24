# Development Roadmap

> Status: Draft v1
> This is a **sequencing plan**, not a schedule. Estimates are relative effort, not calendar dates.

---

## Sequencing Principle

> **Build the engine first, prove it with tests, then wrap it in infrastructure.**

The tournament engine has no dependencies, so it can be built and fully verified before a database
exists. This ordering front-loads the hardest correctness work into the phase where iteration is
cheapest — changing a rule in a pure function costs nothing; changing it after it has been
reimplemented in three layers costs a great deal.

Each phase ends with a **verifiable checkpoint**. A phase is not done because its code exists; it is
done when its checkpoint passes.

---

## Phase 0 — Documentation & Design  ✅ (this phase)

**Delivered**

- domain model, tournament rules, lifecycle, scoring, standings, knockout rules
- architecture and ADRs
- proposed relational model
- API structure
- this roadmap

**Checkpoint** — every question in the brief has a documented answer, and the domain vocabulary is
stable enough that the entity names in the engine will match the entity names in these documents.

**Explicitly not done:** no code, no dependencies, no schema, no scaffolding.

---

## Phase 1 — Tournament Engine (pure domain)

**The most important phase in the project.** Effort: large.

### Scope

1. **Workspace skeleton** — monorepo, TypeScript, Vitest, ESLint with dependency-boundary rules.
   `packages/domain` with an empty `dependencies` map.
2. **Types & configuration** — entity types, `TournamentConfiguration`, defaults, `Result<T, E>`,
   `DomainError`, injected `Clock` and `SeededRng`.
3. **Scoring engine** — `isSetWon`, `getSetWinner`, `validateSetScore`, `isMatchDecided`,
   `getMatchWinner`, `resolveSetRules`, `computeMatchContribution` (all result types, all policies).
4. **Standings engine** — accumulation, the tie breaker registry, block partitioning with
   re-partitioning, head-to-head mini-tables, unresolved-tie marking, `TieBreakDecision` as input.
5. **Draw engine** — group sizing, snake seeding, club separation (best-effort), seeded PRNG.
6. **Fixture engine** — round-robin circle method, `matchesPerOpponent`.
7. **Qualification engine** — qualifier resolution, seeded ordering, cross-group comparison,
   blocking on unresolved ties.
8. **Knockout engine** — bracket sizing, structure generation with slot links, seeded and cross-group
   placement, bye placement and cascade, `propagateWinner`, `resolveChampion`, `recomputeBracket`.
9. **State machines** — transition tables and guards for tournament, category, stage, match, set.

### Checkpoint

A single test — no database, no server, no mocks — that runs the default example configuration end
to end:

```
16 teams -> draw into 4 groups of 4
         -> generate 24 group matches (6 per group)
         -> feed scripted results
         -> compute standings, resolve a deliberate 3-way tie
         -> qualify 8 teams
         -> build a bracket of 8 with cross-group seeding
         -> play QF, SF, Final
         -> assert the champion
```

Plus: a second run with a **different** configuration (3 groups of 5, top 1 + best 1 third, bracket
of 4 with byes, best of 5 to 15) producing a correct and *different* result. If the engine is
genuinely generic, this is a config change and not a code change. **This is the real test of Phase 1.**

Target: near-total coverage of `packages/domain`, whole suite under one second.

---

## Phase 2 — Contracts & Persistence

Effort: medium.

### Scope

1. **`packages/contracts`** — Zod schemas for configuration, requests, responses, socket events, and
   the error-code union.
2. **`packages/database`** — Drizzle schema implementing
   [database-design.md](../database/database-design.md), including every constraint and index.
3. **Migrations** — initial migration, reviewed by hand.
4. **Docker PostgreSQL** — local `docker-compose.yml`.
5. **Repositories** — mapping between database rows and engine types, in both directions.
6. **Transaction helpers** — `withTransaction`, row-locking utilities.
7. **Seed script** — the default example tournament with realistic data.

### Checkpoint

Integration tests against Docker PostgreSQL proving: every constraint from §5 of the database
document actually rejects what it should (especially the partial unique index on live court usage);
round-tripping an engine entity through a repository is lossless; the seed script produces a
tournament the engine can immediately operate on.

---

## Phase 3 — Application Layer & API

Effort: large.

### Scope

1. **Application use cases** — one per command, owning transaction boundaries:
   activate stage, execute draw, start match, update set score, complete set, complete match,
   report walkover, report retirement, correct match, resolve tie, generate bracket, withdraw team.
2. **Express server** — routing, middleware chain, error mapping, request ids, structured logging.
3. **Auth** — login, refresh, JWT verification, role guards, scorer assignment checks.
4. **Public API** — read projections and caching headers.
5. **Admin API** — the full surface from [api-design.md](../api/api-design.md) §5.
6. **Scorer API** — §6.
7. **Derived-data orchestration** — recompute standings and propagate brackets inside the same
   transaction as the triggering change.
8. **Audit** — `AuditLogEntry` written in the same transaction as every admin action.

### Checkpoint

API integration tests covering: the full lifecycle over HTTP; authorisation matrix (public cannot
write, scorer cannot correct, scorer cannot score an unassigned match); `409` on stale revision;
correction recomputing standings; correction refused when downstream knockout matches have been
played; responses validating against the `contracts` schemas.

---

## Phase 4 — Realtime

Effort: small–medium.

### Scope

1. Socket.IO server colocated with Express.
2. Room management and authorisation on join.
3. `EventPublisher` invoked **after commit** only.
4. Every event from [api-design.md](../api/api-design.md) §9.
5. Client reconciliation helper (revision-gap detection) in `packages/contracts` or a small shared
   client library.

### Checkpoint

Two connected clients see a score update within ~1 second of the HTTP write. A client that
disconnects, misses events, and reconnects converges to correct state via refetch. A rolled-back
transaction broadcasts nothing.

---

## Phase 5 — Public Frontend

Effort: medium–large.

### Scope

Next.js App Router, Tailwind, shadcn/ui, TanStack Query, socket subscription:

- tournament landing and category list
- schedule with date / court / category filters
- live match view with real-time scores
- standings tables, with tie and qualification states clearly marked
- knockout bracket visualisation (including byes and walkovers)
- results archive and champion page
- responsive, mobile-first — spectators are on phones at a venue

### Checkpoint

Playwright: a spectator can follow a tournament from schedule to champion. Standings and bracket
update live without a reload. Lighthouse passes on mobile. **No tournament rule is computed in the
frontend** — verified by lint boundaries and review.

---

## Phase 6 — Scorer Interface

Effort: medium. **Highest UX risk in the project.**

### Scope

- scorer login and assigned-match list
- pre-match confirmation screen (teams, court, rules in force)
- large-target scoring UI: two big buttons, current score, set history
- undo, explicit set completion, automatic match completion
- walkover and retirement flows with confirmation
- stale-revision conflict handling with a clear resynchronise path
- connection-status indicator

### Design constraints

Usable one-handed on a phone, at arm's length, in a noisy hall, by a volunteer who was trained for
two minutes. Every destructive action confirms. The current score is the largest element on screen.

### Checkpoint

Playwright: score a full best-of-3 including a deuce to the cap, an undo, and a retirement.
A usability pass with someone who has not seen the app before.

---

## Phase 7 — Admin Interface

Effort: large.

### Scope

- tournament and category CRUD
- **configuration editor with live preview** — "4 groups of 4 → 8 qualifiers → bracket of 8, 0 byes"
- player and registration management, confirmation, waitlist
- team management, seeding, withdrawal
- draw preview and execution
- stage activation with a pre-flight validation report
- match scheduling, court assignment, scorer assignment
- **tie resolution UI** — the blocking state, comparative statistics, recording the decision
- match correction with mandatory reason
- audit log viewer
- live operations dashboard (courts, live matches, upcoming)

### Checkpoint

Playwright: an admin runs the default example tournament from creation to champion without touching
the database directly. The tie-resolution flow is exercised with a deliberately constructed
unresolvable tie. Every correction appears in the audit log.

---

## Phase 8 — Hardening & Deployment

Effort: medium.

### Scope

- full golden-path E2E across all roles simultaneously
- load test: many public readers plus concurrent scorers
- error boundaries, empty states, loading skeletons
- accessibility pass (keyboard, contrast, screen reader on public views)
- operational docs: runbook, backup/restore, troubleshooting
- CI/CD, environment configuration, Vercel + Railway deployment
- monitoring and error tracking

### Checkpoint

A real tournament — or a full dress rehearsal — runs on the system, with a documented rollback plan.

---

## Dependency Graph

```
Phase 0 (docs)
   |
Phase 1 (engine) ---------------------+
   |                                  |
Phase 2 (contracts + persistence)     |
   |                                  |
Phase 3 (application + API) ----------+
   |                    |
Phase 4 (realtime)      |
   |                    |
   +------> Phase 5 (public frontend)
   +------> Phase 6 (scorer UI)
   +------> Phase 7 (admin UI)
                        |
                 Phase 8 (hardening + deploy)
```

Phases 5, 6 and 7 can proceed in parallel once Phase 3 is stable; Phase 6 additionally wants Phase 4
to feel right. Phases 1–3 are strictly sequential.

---

## Definition of Done (every phase)

- [ ] TypeScript strict mode, no `any` outside justified boundaries
- [ ] tests written and passing at the appropriate level
- [ ] no tournament rule outside `packages/domain`
- [ ] package boundary lint passes
- [ ] documentation updated where behaviour diverged from this plan
- [ ] phase checkpoint demonstrably passes

---

## Risk Register

| Risk | Impact | Mitigation |
|---|---|---|
| Rules leak into API or UI for expediency | High — the core goal is lost | CI boundary enforcement; the Phase 1 two-configuration checkpoint |
| Configuration flexibility becomes unbounded | High — untestable combinatorics | Only documented options are supported; Tier 2 validation rejects incoherent combinations |
| Scorer UI fails under real venue conditions | High — bad data at the source | Phase 6 usability testing with real volunteers; large targets; undo everywhere |
| Derived data drifts from matches | High — wrong standings decide qualification | Everything recomputable; verification against a fresh computation at stage completion |
| Tie-breaking edge cases found during an event | Medium — blocks progression | Explicit blocking + admin resolution path, designed in from the start |
| Realtime cannot scale past one instance | Medium | Accepted for V1; Redis adapter is a scoped, documented change ([ADR-021](../architecture/decisions.md#adr-021)) |
| Scope creep into V2 formats | Medium | Extension points documented; double elimination and Swiss are explicitly out of scope |

---

## Post-V1 Candidates

Not committed, listed so extension points stay honest:

double elimination · Swiss format · league/season play · public self-registration with payment ·
team-vs-team ties (multiple matches per encounter) · player statistics across tournaments ·
PDF and CSV export · multi-tenancy · offline scoring with sync · live streaming overlays ·
scheduling optimisation with rest-time constraints · internationalisation
