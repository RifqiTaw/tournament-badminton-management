# Badminton Tournament Management System

A **configurable** tournament management system for badminton events — group stages, round robin,
standings, qualification, knockout brackets, and live scoring.

> **Project status: Phase 3 — Application layer and Express API complete.**
> The pure domain engine, shared contracts, PostgreSQL/Drizzle persistence, transactional use cases,
> authentication/RBAC, and `/api/v1` public/admin/scorer surfaces are implemented. See
> [current-status.md](docs/development/current-status.md) for the handoff summary.

---

## What This Is

A system that runs a tournament from registration to champion:

```
Registration -> Group Draw -> Round Robin -> Standings
             -> Qualification -> Knockout -> Final -> Champion
```

Crucially, it is **not** built around any one tournament. The number of groups, teams per group,
points per set, how many teams qualify, and the order of tie breakers are all **configuration**.
Running a different tournament means entering different settings, not editing code.

### Core Principle

> **Configuration is data. The engine is the interpreter. Rules never live in the UI.**

The tournament engine is pure TypeScript with zero dependencies. It does not know that PostgreSQL,
Express, or React exist. It is deterministic — the same inputs always produce the same standings,
the same draw, and the same bracket — which makes it fully testable without any infrastructure.

---

## Who Uses It

| Role | Can do |
|---|---|
| **Admin** | Manage tournaments, categories, registrations, teams, groups, matches, courts, schedules, standings, brackets, and configuration |
| **Scorer** | See assigned matches, start a match, enter scores, complete sets and matches, report walkovers and retirements |
| **Public** | View tournaments, categories, schedules, live matches, standings, results, brackets, and champions — no account needed |

---

## Supported Formats (V1)

1. **Group + Round Robin + Knockout** — groups play round robin, top N qualify, single-elimination
   bracket decides the champion
2. **Single Elimination** — straight knockout from a seeded draw

Extension points are designed in for double elimination, Swiss, and league formats, but those are
explicitly **not** implemented in V1. See
[tournament-rules.md §8](docs/domain/tournament-rules.md#8-extension-points).

---

## Configurable Rules

| Area | Options |
|---|---|
| **Group stage** | number of groups, teams per group, matches per opponent, how uneven groups are handled |
| **Qualification** | top N per group, best third-placed teams, seeding strategy |
| **Knockout** | bracket sizing, bye policy, seeding strategy, third-place match |
| **Scoring** | best of N, points to win, win by, maximum points, deciding-set overrides |
| **Standings** | points per win/loss, ordered tie breakers, walkover and retirement handling |
| **Draw** | manual, random, or seeded with snake distribution and club separation |

### Default Example Configuration

Used as a starting template and as a test fixture — **never as hardcoded logic**:

```
Men's Doubles
  Group stage:   4 groups of 4, single round robin
  Qualification: top 2 per group -> 8 qualifiers
  Knockout:      bracket of 8 (Quarter Final, Semi Final, Final)
  Scoring:       best of 3, 21 points, win by 2, maximum 30
```

---

## Architecture at a Glance

```
Next.js (web)  ->  Express (API)  ->  Application layer  ->  Tournament Engine (pure)
                                            |
                                            +-------------->  PostgreSQL (Drizzle)
                                            |
                                            +-------------->  Socket.IO (planned after Phase 3)
```

Strict boundaries:

- **The engine** knows tournament rules and nothing else — no database, no HTTP, no DOM, no clock,
  no randomness (both are injected).
- **The application layer** owns transactions and orchestration. It is the only layer that knows
  both the engine and persistence.
- **The API** handles auth, validation, and HTTP mapping. It contains no tournament rules.
- **The frontend** renders what the API returns. It computes no standings, decides no set winners.
- **Realtime** remains deferred; when added it will be broadcast-only and post-commit. PostgreSQL is
  the sole source of truth.

Full detail: [architecture.md](docs/architecture/architecture.md).

---

## Planned Technology

| Layer | Choice |
|---|---|
| Frontend | Next.js, React, TypeScript, Tailwind CSS, shadcn/ui |
| Backend | Express.js, TypeScript |
| Database | PostgreSQL with Drizzle ORM |
| Validation | Zod (schemas shared between frontend and backend) |
| Realtime | Socket.IO |
| Testing | Vitest (unit, integration), Playwright (E2E) |
| Local database | Docker PostgreSQL |
| Deployment (later) | Vercel (web) + Railway (API, Socket.IO, PostgreSQL) |

The domain, contracts, database, application/API, and authentication layers are installed. Frontend
and realtime delivery remain future phases.

---

## Documentation

### Domain

| Document | Covers |
|---|---|
| [domain-model.md](docs/domain/domain-model.md) | Every entity: responsibility, attributes, relationships, invariants, lifecycle, and whether it is configuration, transactional, or derived data |
| [tournament-rules.md](docs/domain/tournament-rules.md) | The configuration schema, group generation, match generation, formats, extension points, and when configuration can change |
| [tournament-lifecycle.md](docs/domain/tournament-lifecycle.md) | All state machines and their guards; withdrawal, walkover, retirement, correction, audit, and the realtime model |
| [scoring-rules.md](docs/domain/scoring-rules.md) | Set and match win conditions, score validation, and how non-standard results are scored |
| [standings-and-tiebreakers.md](docs/domain/standings-and-tiebreakers.md) | How standings are computed, the tie breaker catalogue, head-to-head mini-tables, and unresolvable ties |
| [knockout-rules.md](docs/domain/knockout-rules.md) | Bracket sizing, byes, seeding, winner propagation, and champion resolution |

### Architecture

| Document | Covers |
|---|---|
| [architecture.md](docs/architecture/architecture.md) | Layers, package structure, request flow, boundaries, error model, testing strategy |
| [decisions.md](docs/architecture/decisions.md) | 22 architecture decision records, plus deferred questions |

### Database & API

| Document | Covers |
|---|---|
| [database-design.md](docs/database/database-design.md) | Proposed relational model: tables, keys, constraints, indexes, database-level invariants, transaction boundaries |
| [api-design.md](docs/api/api-design.md) | `/api/v1` structure, public/admin/scorer surfaces, conventions, error codes, Socket.IO contract |

### Development

| Document | Covers |
|---|---|
| [development-roadmap.md](docs/development/development-roadmap.md) | Phases 0–8, checkpoints, dependency graph, risk register |

---

## Key Domain Decisions

Short answers; each links to the full reasoning.

| Question | Decision |
|---|---|
| Source of truth for standings? | **Terminal matches.** Standings are derived and cached, never authored ([§1](docs/domain/standings-and-tiebreakers.md#1-source-of-truth)) |
| How are ties resolved? | An ordered, configurable tie breaker chain applied **within tied blocks**, re-partitioning after each step ([§3](docs/domain/standings-and-tiebreakers.md#3-ranking-algorithm)) |
| Tie that cannot be resolved? | The engine never guesses. Qualification **blocks**; an admin records an explicit decision that becomes an engine **input** ([§6](docs/domain/standings-and-tiebreakers.md#6-unresolvable-ties)) |
| Team withdraws? | Played results stand; remaining matches become walkovers; the team cannot qualify ([§8.1](docs/domain/tournament-lifecycle.md#81-team-withdrawal)) |
| Walkover? | Terminal with `resultType = WALKOVER`; win and sets credited, rally points **not**, by default ([§8.2](docs/domain/tournament-lifecycle.md#82-walkover)) |
| Player retires? | Played sets stand exactly as played; opponent wins; displayed as `RET` ([§8.3](docs/domain/tournament-lifecycle.md#83-retirement)) |
| When can configuration change? | Freely until the **stage it governs** activates, then frozen. Overrides are possible but audited ([§9](docs/domain/tournament-rules.md#9-when-configuration-can-change)) |
| When is a tournament immutable? | At `COMPLETED`. Reopening requires an audited admin action ([§10](docs/domain/tournament-rules.md#10-when-a-tournament-becomes-immutable)) |
| Knockout participants? | Qualifiers ordered by group rank then cross-group strength, placed by seeding strategy ([§3](docs/domain/knockout-rules.md#3-participant-assignment)) |
| Winner propagation? | Each slot has `feedsIntoSlotId`; the winner is written forward in the same transaction ([§4](docs/domain/knockout-rules.md#4-winner-propagation)) |
| Bracket not a power of two? | Round up to the next power of two; the shortfall becomes byes for the top seeds ([§2](docs/domain/knockout-rules.md#2-bracket-sizing)) |
| How are groups generated? | Seeded snake distribution with a deterministic PRNG and best-effort club separation ([§5](docs/domain/tournament-rules.md#5-group-generation)) |
| How are matches generated? | Round-robin circle method; knockout matches come from the bracket structure ([§6](docs/domain/tournament-rules.md#6-match-generation)) |
| Score correction? | Two tiers: scorers correct live matches freely; admins correct completed matches with a mandatory reason and full recomputation ([§8.4](docs/domain/tournament-lifecycle.md#84-score-correction)) |
| Audit? | Append-only `audit_log`, written in the same transaction as the change ([§8.5](docs/domain/tournament-lifecycle.md#85-administrative-audit)) |
| Match state transitions? | An explicit guarded state machine in the engine; enforced across domain, application, and API layers ([§9](docs/domain/tournament-lifecycle.md#9-match-state-transition-control)) |
| Realtime? | PostgreSQL is truth; Socket.IO broadcasts after commit; clients reconcile by revision ([§10](docs/domain/tournament-lifecycle.md#10-realtime-update-model)) |

---

## Project Structure (planned)

```
tournament-badminton-management/
├── apps/
│   ├── web/          Next.js frontend
│   └── api/          Express backend
├── packages/
│   ├── domain/       THE ENGINE — pure, zero dependencies
│   ├── contracts/    Zod schemas + shared types
│   ├── database/     Drizzle schema + repositories
│   └── config/       shared tooling presets
├── docs/             (this phase)
└── README.md
```

---

## Getting Started

Install dependencies with `npm install`. Local PostgreSQL runs through `docker compose up -d
postgres` on port `5434`; then run `npm run db:migrate` and `npm run db:seed`.

**Read in this order:**

1. [domain-model.md](docs/domain/domain-model.md) — the vocabulary everything else uses
2. [tournament-rules.md](docs/domain/tournament-rules.md) — what is configurable and why
3. [architecture.md](docs/architecture/architecture.md) — how the layers fit together
4. [development-roadmap.md](docs/development/development-roadmap.md) — what gets built next

**Next milestone:** Phase 3 — application orchestration and the Express API, keeping transaction
ownership outside repositories and tournament rules inside the domain engine.
#   t o u r n a m e n t - b a d m i n t o n - m a n a g e m e n t  
 
