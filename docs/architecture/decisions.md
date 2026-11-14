# Architecture Decision Records

> Status: Draft v1
> Format: lightweight ADR — context, decision, alternatives, consequences.
> All records are `Accepted` for V1 unless stated otherwise.

---

## Index

| # | Decision | Status |
|---|---|---|
| [ADR-001](#adr-001) | Pure, dependency-free tournament engine | Accepted |
| [ADR-002](#adr-002) | Monorepo with enforced package boundaries | Accepted |
| [ADR-003](#adr-003) | Standings are derived, cached as a snapshot | Accepted |
| [ADR-004](#adr-004) | Configuration is data, snapshotted at activation | Accepted |
| [ADR-005](#adr-005) | Stage-scoped configuration locking | Accepted |
| [ADR-006](#adr-006) | Unresolvable ties block qualification | Accepted |
| [ADR-007](#adr-007) | Bracket as a static slot graph with explicit links | Accepted |
| [ADR-008](#adr-008) | Byes over a preliminary round | Accepted |
| [ADR-009](#adr-009) | Deterministic seeded randomness | Accepted |
| [ADR-010](#adr-010) | Realtime is broadcast-only; writes go over HTTP | Accepted |
| [ADR-011](#adr-011) | Optimistic concurrency via match revision | Accepted |
| [ADR-012](#adr-012) | Two-tier score correction with mandatory audit | Accepted |
| [ADR-013](#adr-013) | Category, not tournament, is the unit of competition | Accepted |
| [ADR-014](#adr-014) | Team as the universal competitor abstraction | Accepted |
| [ADR-015](#adr-015) | Withdrawal keeps played results | Accepted |
| [ADR-016](#adr-016) | Walkover credits no rally points by default | Accepted |
| [ADR-017](#adr-017) | Shared Zod contracts package | Accepted |
| [ADR-018](#adr-018) | REST over GraphQL/tRPC | Accepted |
| [ADR-019](#adr-019) | Drizzle ORM with SQL-level invariants | Accepted |
| [ADR-020](#adr-020) | UUID v7 identifiers | Accepted |
| [ADR-021](#adr-021) | Single Socket.IO instance for V1 | Accepted (revisit) |
| [ADR-022](#adr-022) | No public write access, no self-service accounts | Accepted |
| [ADR-023](#adr-023) | Generic scheduler package; one schedule lock per tournament | Accepted (Phase S1) |
| [ADR-024](#adr-024) | Persisted scheduling inputs, a schedule revision, and drafts beside the schedule | Accepted (Phase S2) |
| [ADR-025](#adr-025) | A deterministic heuristic solver in TypeScript, producing drafts only | Accepted (Phase S3) |
| [ADR-026](#adr-026) | Applying a draft run: re-derived, all-or-nothing, never trusted | Accepted (Phase S4) |
| [ADR-027](#adr-027) | The scheduling planner: one board read, venue time, no optimistic writes | Accepted (Phase S5) |

---

<a id="adr-001"></a>
## ADR-001 — Pure, dependency-free tournament engine

**Context.** Tournament rules are the most complex and most correctness-critical part of the system.
They must be verifiable, and they must survive changes to the web framework or database.

**Decision.** `packages/domain` is pure TypeScript with an empty `dependencies` map. No I/O, no
framework imports, no ambient non-determinism. All time and randomness are injected via `Clock` and
`SeededRng`. Expected failures are returned as `Result<T, DomainError>`, not thrown.

**Alternatives.** (a) Rules inside Express services — fast to start, untestable without a server, and
rules inevitably leak into routes. (b) Rules in the database as functions/triggers — fast, but
untestable, unversionable in TypeScript, and invisible to the type system.

**Consequences.** Tests run in milliseconds with no infrastructure. The engine is reusable in a CLI,
a worker, or an offline tool. Cost: an explicit mapping layer between persistence rows and engine
types, and the discipline to keep the dependency list empty. Enforced by CI.

---

<a id="adr-002"></a>
## ADR-002 — Monorepo with enforced package boundaries

**Context.** Frontend and backend need shared types and validation. Duplicating them causes drift.

**Decision.** One workspace: `apps/web`, `apps/api`, `packages/domain`, `packages/contracts`,
`packages/database`, `packages/config`. Boundaries enforced by package manifests plus an ESLint
`no-restricted-imports` rule, checked in CI.

**Alternatives.** Separate repositories with a published shared package — heavier release process for
a small team. A single application package — no boundary enforcement at all.

**Consequences.** Atomic cross-cutting changes; one type source. Cost: workspace tooling setup and
slightly more build configuration.

---

<a id="adr-003"></a>
## ADR-003 — Standings are derived, cached as a snapshot

**Context.** Standings could be stored and incrementally updated, or computed from matches on demand.

**Decision.** Standings are a pure function of terminal matches + config + recorded tie-break
decisions. The computed table is cached in `standings_snapshot`, recomputed in the same transaction
whenever a contributing match changes terminal state. **The snapshot is a cache, never truth.**

**Alternatives.** (a) Incremental stored table — fast, but drifts after corrections and is painful to
repair. (b) Compute on every read with no cache — always correct, but wasteful under public polling.

**Consequences.** Corrections are recomputations. The snapshot can be dropped and rebuilt at any
time. Cost: recomputation on every match completion (trivial at tournament scale — tens of matches
per group) and a verification step at stage completion.

---

<a id="adr-004"></a>
## ADR-004 — Configuration is data, snapshotted at activation

**Context.** The system must not be hardcoded to one tournament, yet completed results must not
change retroactively when settings are edited.

**Decision.** All rules live in `TournamentConfiguration` as validated JSON. Activating a stage
copies the effective config into `Stage.configSnapshot`. Creating a match copies the scoring rules
into `Match.scoringRulesSnapshot`. Consumers read snapshots, never live config.

**Alternatives.** Read live configuration everywhere — simple until someone edits mid-tournament and
silently rewrites history. Version configs without snapshots — requires resolving the right version
at every read.

**Consequences.** A mid-tournament change cannot alter played matches. Cost: duplicated JSON per
stage and per match (small), and a mapping step at creation time.

---

<a id="adr-005"></a>
## ADR-005 — Stage-scoped configuration locking

**Context.** "Locked once started" is too coarse: knockout settings are legitimately editable while
the group stage is running.

**Decision.** Locking is per stage. A configuration section freezes when the stage it governs
activates. An audited `override` endpoint can force a change, invalidating and recomputing affected
derived data.

**Alternatives.** A global lock flag — blocks legitimate edits. No locking — allows silent corruption.

**Consequences.** Admins retain useful flexibility; the risky path exists but is explicit and
audited. Cost: a more detailed permission matrix (documented in
[tournament-rules.md](../domain/tournament-rules.md) §9).

---

<a id="adr-006"></a>
## ADR-006 — Unresolvable ties block qualification

**Context.** A tie surviving every configured tie breaker is rare but real, especially in 4-team
round robins.

**Decision.** The engine never invents an order. Tied teams share a rank and a `tieGroupId`. If the
tie straddles the qualification cut-off, the category cannot advance; an admin records an explicit
`TieBreakDecision` (drawn lot, committee decision, playoff). That decision is then an **input** to
`computeStandings`, so determinism holds.

**Alternatives.** Fall back to team id / alphabetical / insertion order — deterministic but
arbitrary, and indistinguishable from a real result. Auto-random — hides a decision that a referee
should own.

**Consequences.** No silent arbitrary outcomes; the decision is attributable and auditable.
Recomputation reproduces resolved tables exactly. Cost: an admin UI surface and a blocking state
that must be clearly explained to the user.

---

<a id="adr-007"></a>
## ADR-007 — Bracket as a static slot graph with explicit links

**Context.** Knockout progression can be recomputed from results on each read, or stored as a wired
tree.

**Decision.** At bracket creation, every round, slot, and `feedsIntoSlotId` link is created.
Propagation writes a winner into the linked slot. Slot occupancy is classified as derived and is
fully reconstructible by replaying matches.

**Alternatives.** Recompute pairings on read — no stored structure, but every consumer re-implements
tree maths. Parent pointers computed by index arithmetic — compact, but byes, third-place matches,
and future losers' brackets all become special cases.

**Consequences.** Propagation is one field write. Byes, third-place matches, and future formats fit
the same model (`LOSER_OF` is already reserved). Rendering is a simple query. Cost: `bracketSize * 2 - 1`
slot rows per bracket — negligible.

---

<a id="adr-008"></a>
## ADR-008 — Byes over a preliminary round

**Context.** Qualifier counts are frequently not a power of two.

**Decision.** `bracketSize = 2^ceil(log2(Q))`; the shortfall becomes byes awarded to the top seeds.

**Alternatives.** A preliminary round — fairer, but adds a round, extra scheduling, and a second
bracket shape. Forcing organisers to pick power-of-two qualifier counts — restrictive and
unrealistic.

**Consequences.** Any qualifier count `>= 2` works, with no extra round. Top seeds get an advantage,
which is the conventional and expected behaviour. `PRELIMINARY_ROUND` is reserved in the enum as an
extension point.

---

<a id="adr-009"></a>
## ADR-009 — Deterministic seeded randomness

**Context.** Draws are random, but random behaviour is untestable and unauditable when it is
irreproducible.

**Decision.** Every draw consumes a seeded PRNG initialised from `Tournament.drawSeed` combined with
the stage id and a draw nonce. `Math.random()` is banned in the engine. A re-draw increments the
nonce, is recorded, and is itself reproducible.

**Alternatives.** `Math.random()` — untestable and unauditable. Storing only the result — auditable
but not reproducible or explainable.

**Consequences.** Draws are replayable and disputes are answerable. Tests need no RNG mocking.
Cost: `drawSeed` and the nonce must be persisted and treated as immutable once used.

---

<a id="adr-010"></a>
## ADR-010 — Realtime is broadcast-only; writes go over HTTP

**Context.** Socket.IO supports bidirectional messaging, and scoring is the obvious candidate for it.

**Decision.** All writes are HTTP requests. Sockets carry server-to-client events only, published
after commit, each carrying a `revision`.

**Alternatives.** Socket-based writes — lower latency, but a second write path needing its own auth,
validation, audit, and error semantics. Polling only — simpler, but a poor live scoreboard.

**Consequences.** One validated, authenticated, audited write path. A client that misses every event
and reloads is still correct. Scoring works over a flaky socket. Cost: slightly higher per-write
latency, which is irrelevant at human scoring speed.

---

<a id="adr-011"></a>
## ADR-011 — Optimistic concurrency via match revision

**Context.** Two devices may open the same match — a scorer's tablet and an admin's laptop.

**Decision.** `Match.revision` increments on every mutation. Scoring commands may carry
`expectedRevision`; a mismatch returns `409 STALE_REVISION` with current state. Writes additionally
take a row lock for the transaction.

**Alternatives.** Last-write-wins — silently loses points. Pessimistic session locking — needs
lock lifecycle management and breaks when a device goes offline.

**Consequences.** Conflicts are detected and surfaced rather than silently resolved. Doubles as the
reconciliation mechanism for realtime clients. Cost: clients must handle a `409` path.

---

<a id="adr-012"></a>
## ADR-012 — Two-tier score correction with mandatory audit

**Context.** Scorers make mistakes during play; errors are also found after a match is completed.

**Decision.** Tier 1: while `IN_PROGRESS`, the assigned scorer corrects freely (recorded as
`MatchEvent`). Tier 2: once `COMPLETED`, only an admin may correct, with a **required reason**,
written as an `AuditLogEntry`, triggering recomputation of downstream derived data. A correction
that would change a knockout winner whose downstream matches have been played is refused with
`409 DOWNSTREAM_MATCHES_PLAYED`.

**Alternatives.** Allow anyone to edit anything — no integrity. Allow no corrections — unusable in
the real world.

**Consequences.** Live scoring stays frictionless; historical changes are attributable. The blast
radius of a correction is always explicit. Cost: recomputation logic and a correction UI.

---

<a id="adr-013"></a>
## ADR-013 — Category, not tournament, is the unit of competition

**Context.** A badminton event runs Men's Doubles, Women's Singles, Mixed Doubles and so on, each
with its own draw, schedule, standings and champion.

**Decision.** Groups, stages, brackets, standings, configuration and champions all belong to a
`TournamentCategory`. `Tournament` is a container for identity, courts and scheduling.

**Alternatives.** Tournament-level groups and brackets — forces one tournament per category, which
breaks shared courts and a shared schedule.

**Consequences.** Categories progress independently and can use different formats within one event.
Cost: one extra level in almost every query and URL path.

---

<a id="adr-014"></a>
## ADR-014 — Team as the universal competitor abstraction

**Context.** Singles has one player per side; doubles has two.

**Decision.** The engine only ever reasons about `Team`. A singles team has one member; a doubles
team has two. `Match` references `homeTeamId` / `awayTeamId` exclusively.

**Alternatives.** Separate singles and doubles match models — duplicates every rule. Match references
players directly — forces every algorithm to handle both arities.

**Consequences.** One scoring engine, one standings engine, one bracket engine, for both disciplines.
Team-vs-team ties (multiple matches per encounter) would need a new layer above `Match` — out of
scope for V1 and noted as such.

---

<a id="adr-015"></a>
## ADR-015 — Withdrawal keeps played results

**Context.** A team that withdraws mid-group has already affected other teams' records.

**Decision.** Default `KEEP_PLAYED_RESULTS`: completed matches stand; remaining matches become
walkovers to the opponents; the team stays in the table marked `WITHDRAWN` and cannot qualify.
`VOID_ALL_RESULTS` is defined as a configuration option but **not implemented in V1**.

**Alternatives.** Void everything — arguably fairer, but retroactively changes opponents' records and
can rewrite an already-published standings table mid-event.

**Consequences.** Published results stay stable and the schedule is unaffected. Known asymmetry:
teams that played the withdrawn team before it withdrew have a real result, while later opponents get
a walkover. Because standings are derived, adding `VOID_ALL_RESULTS` later is a filter change, not a
migration.

---

<a id="adr-016"></a>
## ADR-016 — Walkover credits no rally points by default

**Context.** A walkover must produce a win, but a synthetic 21-0, 21-0 scoreline distorts
point-difference tie breakers more than any real match can.

**Decision.** Default `CREDIT_MINIMUM_WIN`: the win and the set tally are credited; **rally points
are not**. `CREDIT_FULL_SCORE` and `NO_CREDIT` are available. `walkoverPolicy` and
`StandingsRules.countWalkoverPoints` are validated together; a contradictory pair is rejected at
configuration time.

**Alternatives.** Always credit a full synthetic scoreline — common elsewhere, but lets an
uncontested match decide a group. Never credit a win — breaks the bracket, which needs a winner.

**Consequences.** Tie breakers reflect actual play. Cost: a match that shows `W/O` with a 2-0 set
tally and no points, which the UI must label clearly.

---

<a id="adr-017"></a>
## ADR-017 — Shared Zod contracts package

**Decision.** `packages/contracts` holds Zod schemas and inferred types for every request, response,
configuration object and socket event. The browser form and the Express handler validate against the
same schema object.

**Alternatives.** Duplicate validation per side — drifts. OpenAPI codegen — more machinery than this
project needs.

**Consequences.** Client and server cannot disagree about a shape. Types are inferred, never
hand-written. Cost: `contracts` must stay free of server-only imports.

---

<a id="adr-018"></a>
## ADR-018 — REST over GraphQL / tRPC

**Decision.** Versioned REST at `/api/v1`, resource-oriented, JSON only.

**Alternatives.** GraphQL — flexible querying, but overkill for a fixed set of views and awkward to
cache publicly. tRPC — excellent DX, but couples the frontend to the server's TypeScript and makes a
future non-JS client (scoreboard display, mobile app) harder.

**Consequences.** Public endpoints are trivially cacheable at the CDN. Any client can integrate.
Cost: some over-fetching, mitigated by purpose-built read projections.

---

<a id="adr-019"></a>
## ADR-019 — Drizzle ORM with SQL-level invariants

**Decision.** Drizzle for schema, migrations and typed queries. Critical invariants are **also**
enforced in PostgreSQL with unique constraints, check constraints and partial indexes.

**Alternatives.** Prisma — more mature tooling, heavier runtime and a separate schema language.
Raw SQL — maximum control, no type safety. Application-only invariants — one bug away from corrupt
data.

**Consequences.** Type-safe queries close to SQL, plus a genuine last line of defence (for example,
a partial unique index guaranteeing one `IN_PROGRESS` match per court). Cost: invariants expressed
twice — intentionally.

---

<a id="adr-020"></a>
## ADR-020 — UUID v7 identifiers

**Decision.** All primary keys are UUID v7, generated at the application layer.

**Alternatives.** Auto-increment integers — leak counts and complicate merging. UUID v4 — random,
causing B-tree index fragmentation. Composite natural keys — brittle when names change.

**Consequences.** Time-sortable, index-friendly, safe to expose, generatable before insert (useful
when the engine needs to reference an entity it is creating). Public URLs use `slug` for tournaments
and readable codes for categories, so opaque ids stay out of shareable links.

---

<a id="adr-021"></a>
## ADR-021 — Single Socket.IO instance for V1

**Decision.** One Socket.IO process with in-memory room state, colocated with the Express API on
Railway.

**Alternatives.** Redis adapter from day one — correct for scale, unnecessary infrastructure for a
single-venue tournament.

**Consequences.** Simple deployment, no extra service. **Known limit:** the API cannot be scaled to
multiple instances without events being lost to clients connected elsewhere. Adding the Redis adapter
is the documented first step when scaling out; this ADR should be revisited then.

---

<a id="adr-022"></a>
## ADR-022 — No public write access, no self-service accounts

**Decision.** V1 has no public registration form and no self-service signup. Admins create
tournaments, enter registrations, and create scorer accounts. Public endpoints are strictly read-only
and unauthenticated.

**Alternatives.** Public player self-registration — needs email verification, spam control, payment
integration and account recovery, none of which is core to running a tournament.

**Consequences.** The security surface is small: two internal roles and an anonymous read surface.
Real tournaments are typically registered via forms or WhatsApp and entered by an organiser anyway.
Public self-registration is a natural V2 feature, and the `Registration` entity is already shaped to
receive it (`PENDING` exists precisely for that flow).

---

<a id="adr-023"></a>
## ADR-023 — Generic scheduler package; one schedule lock per tournament

**Context.** Booking courts and times was checked per team, outside any transaction, and the
category auto-scheduler skipped team checks entirely. A player entered in two categories is two
different teams, so their clashes were invisible; knockout order and tie length were not checked.
A future standalone scheduling product needs the same rules without the tournament model.

**Decision.** Hard scheduling constraints live in `packages/scheduler`: a pure, deterministic,
dependency-free validator over a generic model (resources, participants, items with half-open
intervals, dependencies). It may not import any workspace package (lint-enforced). The API owns a
thin adapter (`apps/api/src/application/tournament-schedule.ts`) that maps matches, courts,
players and bracket wiring onto that model and maps violations back to API errors. Every write of
`matches.courtId`/`matches.scheduledAt`, plus closing or deleting a court, takes one transaction
advisory lock `schedule:{tournamentId}` first, then reads, validates, writes and audits inside the
same transaction; realtime publishes after commit.

**Alternatives.** Putting the rules in `packages/domain` — couples a reusable scheduler to
badminton. A database exclusion constraint on court and time — needs `btree_gist`, whose
availability on the PostgreSQL 10+ shared host is unknown, and cannot express player or knockout
rules anyway. Row locks only — the conflicting row may not exist yet (a new booking), so there is
nothing to lock.

**Consequences.** Concurrent conflicting bookings serialise; the loser gets a controlled 409.
Scheduling writes in one tournament are serialised (bookings are rare and fast). The validator
reports violations involving changed items only, so pre-existing problems never block unrelated
edits. The later solver (Phase S3) reuses the same validator as its authority.

---

<a id="adr-024"></a>
## ADR-024 — Persisted scheduling inputs, a schedule revision, and drafts beside the schedule

**Context.** A solver (S3) and a draft/apply workflow (S4) need the rules a schedule is planned
against to be data, the planner's input to be identifiable, and candidate schedules to exist
without touching the real one.

**Decision.** Migration 0016 (additive): `tournaments.min_rest_minutes` / `schedule_buffer_minutes`
/ `schedule_revision`; `tournament_categories.match_duration_minutes`; on `matches`,
`planned_duration_minutes` (captured when a booking is written) and `schedule_locked_at/_by`;
tables `tournament_sessions`, `court_unavailability`, `schedule_runs`, `schedule_run_assignments`.
`schedule_revision` counts changes to organiser-controlled scheduling inputs and is incremented in
the same transaction as each (bookings, locks, sessions, closures, courts added/closed/removed,
durations, rest, buffer, fixture generation and regeneration) — **not** by score recording. Draft runs
are separate rows tied to a match and court of the same tournament by composite foreign keys; they
never write `matches` and are never served publicly. A run is decided once (DRAFT → APPLIED |
DISCARDED), enforced by the application and by triggers; decided runs are immutable records.
Sessions are optional; overlap is prevented under the schedule lock (no `btree_gist`).

**Alternatives.** Draft columns on `matches` — would leak into public queries and mix proposed with
real. Bumping the revision on every result — drafts would go stale with every rally during a live
tournament, making them useless; instead S4's apply must re-validate as well as compare revisions.
Default session hours — invented policy; refused.

**Consequences.** Legacy bookings (no snapshot) use the current estimate; existing tournaments keep
0 rest until an organiser opts in. Knockout advancement can make a draft's participant assumptions
outdated without moving the revision; the apply step must re-validate, never trust a draft alone.

---

<a id="adr-025"></a>
## ADR-025 — A deterministic heuristic solver in TypeScript, producing drafts only

**Context.** Organisers need a schedule proposed for them, not only checked. This has to work
for:
- multi-day sessions, closures, rest, changeover and locks;
- participants shared across categories;
- TEAM rosters;
- knockout dependencies, where the participants of later rounds are not known yet.

The app deploys as a cPanel Passenger Node bundle on PostgreSQL 10, so the solver can have no
native code, no Python and no extra service.

**Decision.** The solver lives in `@tournament/scheduler` as a pure, zero-dependency function:
`generateSchedule(input, options)`.

How it works:
- **Construction:** a greedy earliest-feasible-slot pass, taking items in dependency order.
- **Improvement:** bounded, seeded local search with four moves: relocate, swap, chain shift and ruin-and-recreate.
- **Feasibility search:** every placement goes through it. The search sweeps forbidden start intervals boundary to boundary, so no move can break a hard constraint.
- **Objective:** lexicographic. Unscheduled items come first; then a weighted, documented, minute-based soft cost.
- **Final check:** the existing validator is the final authority.
- **Determinism:** identical across input orders, hosts and timezones. Input is sorted by id, the generator is seeded mulberry32, budgets count evaluations, and instants avoid `Date`.
- **Unscheduled items:** each is explained, labelled `PROVEN` (true of every schedule of the input, at the configured granularity) or `HEURISTIC` (true of the plan found).
- **Optimality:** never claimed.

How the API uses it:
- `POST /admin/tournaments/:id/schedule-runs` reads the scheduling snapshot in one `REPEATABLE READ` read-only transaction.
- It solves outside any transaction.
- It persists a DRAFT run under the schedule lock, only if the revision and the planning-input hash are unchanged; otherwise it returns `STALE_REVISION`.
- Drafts never write `matches`. Applying a draft is Phase S4.

**Alternatives.**
- **An exact solver** (CP-SAT/OR-Tools, MILP), in Python or as a service. Rejected: it adds infrastructure the hosting cannot run. It also gives no guarantee within a request-sized time limit at hundreds of items.
- **WebAssembly or native solvers.** Rejected: native builds and a heavier deploy.
- **Running in a worker thread.** Not needed yet: the default budget keeps 128 matches near 0.6 s and 256 near 1.3 s on a development laptop. It can be added behind the same function if larger events need it.
- **Simulated annealing with a temperature schedule.** Deferred. Hill-climbing with plateau moves already improves soft cost by 20–30 % on the benchmarks and is easier to reason about.

**Consequences.**
- Plans are good, not proven optimal. A heuristic "unscheduled" reason is a description, not a proof.
- A generation request blocks one event loop while it runs. At the API caps (`maxIterations` ≤ 3000, 60 000 slot searches) that is up to about 2.5 s for 256 fixtures; the default is about 1.3 s.
- Drafts can go stale through results and advancement that do not move the revision. Generation refuses that at persist time, and S4's apply must re-validate as well.
- Weights are an organiser-visible policy: the defaults favour finishing early and short waits.

---

<a id="adr-026"></a>
## ADR-026 — Applying a draft run: re-derived, all-or-nothing, never trusted

**Context.** A draft run is made from a snapshot. Between generation and apply the tournament keeps
moving:
- organisers book, lock, close courts and edit sessions, which move the revision;
- matches start, finish and advance winners, which do not move the revision.

Several admins may act at once. Applying must never overwrite newer state, never half-apply, and
never block scoring.

**Decision.** The workflow has four endpoints:
- `GET /admin/schedule-runs/:id/preview`
- `POST /admin/schedule-runs/:id/validate`
- `POST /admin/schedule-runs/:id/apply`
- `POST /admin/schedule-runs/:id/discard`

**One evaluation for all of them.** A single pure evaluation (`schedule-run-review.ts`) compares a run with the live schedule:
- **Classification:** each fixture is `NEWLY_SCHEDULED`, `RESCHEDULED`, `UNCHANGED`, `PRESERVED_LOCKED`, `UNSCHEDULED` or `CONFLICTED`.
- **Blockers:** an ordered list of reasons the run cannot be applied. An apply answers with the first.
- **Re-validation:** the complete proposal is checked against hard constraints rebuilt from the live tables.

Preview and validate run it in one `REPEATABLE READ` read-only snapshot, with no locks. They are explicitly advisory.

**Apply** is one transaction:
1. Take the tournament's schedule lock, then lock the run row.
2. Require DRAFT.
3. Require the organiser's `expectedScheduleRevision`.
4. Row-lock every fixture in the run, in id order.
5. Rebuild the live state and re-evaluate the run. Staleness is refused through **both** the base revision **and** the planning-input hash: the hash also covers results, statuses and advancement.
6. Refuse PARTIAL runs.
7. Require `acknowledgeWarnings` when a possible knockout-winner clash exists.
8. Write the changed bookings, with each tie's rubbers following it.
9. Increment the revision once, and only if something changed.
10. Mark the run APPLIED and write one audit row with every before/after booking.
11. Commit.
12. Publish realtime events: one for the tournament, one per category, and per match up to 50.

Discard takes the same two locks, so an apply and a discard of one run serialise and the second is refused.

New 409 codes: `SCHEDULE_RUN_APPLIED`, `SCHEDULE_RUN_DISCARDED`, `SCHEDULE_RUN_PARTIAL`, `SCHEDULE_RUN_STALE` and `SCHEDULE_RUN_NEEDS_CONFIRMATION`.

**Alternatives.**
- **Trust the revision alone:** rejected, because scoring and advancement change participants without moving it.
- **Write rows one by one, validating each:** rejected, because swaps would trip over intermediate states. The whole proposal is validated first, and there is no database uniqueness on planned bookings that an intermediate state could violate.
- **Apply the placed subset of a PARTIAL run:** not implemented. Its semantics (what happens to the unplaced fixtures' current bookings, and how the organiser confirms it) need an explicit decision first.
- **Bump the revision on results so drafts go stale through it:** rejected in ADR-024.
- **A transactional outbox for events:** not available. Events are best-effort after commit, as everywhere else.

**Consequences.**
- During a live tournament, any finished or started match makes outstanding drafts stale; the organiser regenerates.
- Scoring is never blocked by a draft. It only waits for the milliseconds an apply holds the row locks of fixtures being written, and an in-progress fixture is never in an apply's write set.
- One audit row per apply, rather than per match, keeps large applies cheap. Per-match history shows the change through the match's own revision and the run's audit row.

---

<a id="adr-027"></a>
## ADR-027 — The scheduling planner: one board read, venue time, no optimistic writes

**Context.** Organisers need one screen to configure, generate, review and apply schedules. It must
be correct while other admins and scorers keep changing the tournament.

**Decision.** `/admin/tournaments/:id/scheduling` is a client page on the existing admin shell and
components. It has three tabs: board, settings, and automatic plans.

**Reads.**
- **Board:** one read-only endpoint, `GET /admin/tournaments/:id/schedule-board`, returns every fixture's booking, effective length, lock and movability, with team names, courts and the tournament timezone, from one snapshot. It reuses the S2 loader and adds no scheduling logic.
- **Settings and runs:** read from the S2–S4 endpoints.

**Time.** Every time is shown and entered in the tournament's IANA zone, using a small `Intl` helper (`schedule-time.ts`), never the browser's.

**Writes.**
- Writes are never optimistic: each one sends the revision on screen, then reloads.
- `STALE_REVISION` reloads the data and keeps what the admin typed.
- The apply dialog re-reads the run's preview when it opens and sends that fresh revision. An older validation never enables apply.

**Freshness.** Realtime `tournament.changed` events, window focus and every write trigger a silent reload, with no skeleton flash. A revision jump the admin did not cause shows a banner.

**The grid.**
- Courts are columns and venue time is rows, one day at a time.
- Each card is as tall as its own booking.
- Cards are buttons, in time order per court.
- A table view is the default on small screens.
- There is no drag-and-drop: manual changes open the existing match editor.

**Alternatives.**
- **Assembling the board from the match list plus per-match detail calls:** rejected. That is N requests, gives no single snapshot, and the list carries neither booking length nor lock.
- **Browser-timezone formatting:** rejected, because it misstates venue times for remote organisers.
- **Drag-and-drop:** deferred. It needs per-drop validation UX and is not required to plan.
- **Virtualizing the grid:** not needed; 300 bookings render in about 0.3 s in jsdom.

**Consequences.**
- One extra read endpoint to keep in step with the loader.
- The planner is as current as the last reload. Realtime is best-effort, so focus and every write also reload.

---

## Deferred / Open Questions

These are **not** decided for V1 and are tracked deliberately:

| # | Question | Current position |
|---|---|---|
| D-1 | Multi-tenancy / organisations | Single-organisation. `Tournament` has no `organisationId`; adding one later is a migration |
| D-2 | Detailed court scheduling (rest time, conflict optimisation) | Hard constraints validated since Phase S1 ([ADR-023](#adr-023)); rest, buffer, sessions, closures, locks and draft runs persisted since S2 ([ADR-024](#adr-024)); a deterministic solver generates draft runs since S3 ([ADR-025](#adr-025)); drafts are previewed, validated and applied atomically since S4 ([ADR-026](#adr-026)), through the admin planner since S5 ([ADR-027](#adr-027)); the S1 category auto-scheduler still deals courts round-robin. Live rescheduling (S6+) is a later phase |
| D-3 | `VOID_ALL_RESULTS` withdrawal policy | Defined, not implemented ([ADR-015](#adr-015)) |
| D-4 | Preliminary round bracket sizing | Enum reserved, not implemented ([ADR-008](#adr-008)) |
| D-5 | Offline scoring with local queue and sync | Out of scope; would need a conflict model beyond revisions |
| D-6 | Public self-registration and payments | Out of scope ([ADR-022](#adr-022)) |
| D-7 | Horizontal scaling of realtime | Redis adapter, when needed ([ADR-021](#adr-021)) |
| D-8 | Per-player statistics across tournaments | `Player` is global, so the data exists; no reporting surface planned for V1 |
| D-9 | Printable reports / PDF export | Not planned for V1 |
| D-10 | Internationalisation | English-only UI strings in V1; no i18n framework |
