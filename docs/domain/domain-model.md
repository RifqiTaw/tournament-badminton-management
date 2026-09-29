# Domain Model

> Status: Draft v1 (design phase — no implementation)
> Scope: entities, responsibilities, relationships, invariants, lifecycle, and data classification.

---

## 1. Purpose

This document defines the **ubiquitous language** of the Badminton Tournament Management System.
Every other document (rules, database, API, architecture) must use these names with these meanings.

The system is a **configurable tournament engine**. It is not a model of one specific event.
Any value that varies between tournaments (number of groups, points per set, tie breaker order,
how many teams qualify) is **configuration data**, never a constant in code.

---

## 2. Data Classification

Every entity is classified into exactly one of three categories. This classification drives
storage decisions, mutability rules, and where logic is allowed to live.

| Class | Meaning | Mutability | Examples |
|---|---|---|---|
| **Configuration** | Describes *how the tournament should behave*. Input to the engine. | Mutable until the stage it governs is activated, then frozen. | `TournamentConfiguration`, `ScoringRules`, `StandingsRules`, `QualificationRules` |
| **Transactional** | Records *what actually happened*. The source of truth. | Append/update under a state machine; corrections are audited. | `Registration`, `Match`, `MatchSet`, `Team`, `Player` |
| **Derived** | Computed from configuration + transactional data. Never authored by a human. | Recomputable at any time; may be cached/materialized. | `Standings`, `BracketSlot` occupancy, qualification outcomes |

**Core rule:** derived data must be reproducible. If the derived store were deleted, the engine
must be able to rebuild it exactly from configuration + transactional data + recorded manual
decisions. This is the property that makes the engine testable.

---

## 3. Entity Catalogue

### 3.1 Tournament

**Responsibility** — The top-level container for a single competitive event. Owns global identity,
timing, ownership, and the lifecycle state that gates mutability everywhere else.

**Important attributes**

- `id`, `slug` (public URL key), `name`, `description`
- `status` — `DRAFT | REGISTRATION_OPEN | REGISTRATION_CLOSED | IN_PROGRESS | COMPLETED | CANCELLED`
- `startDate`, `endDate`, `venue`, `organizerName`
- `drawSeed` — integer seed used for every random draw in this tournament (reproducibility)
- `publishedAt` — when public visibility began
- `timezone` — all schedule display derives from this

**Relationships**

- has many `TournamentCategory`
- has many `Court`
- has one `TournamentConfiguration` *(default/fallback; categories may override)*
- has many `AuditLogEntry`

**Invariants**

- `slug` unique system-wide
- `endDate >= startDate` when both present
- A tournament cannot enter `IN_PROGRESS` with zero categories
- Once `COMPLETED`, no transactional writes are accepted except audited admin corrections
- `drawSeed` is immutable once any draw has been executed

**Lifecycle**

```
DRAFT -> REGISTRATION_OPEN -> REGISTRATION_CLOSED -> IN_PROGRESS -> COMPLETED
  |                                                                    |
  +------------------------- CANCELLED <------------------------------+
```

**Class:** Transactional (its embedded settings are Configuration)

---

### 3.2 TournamentCategory

**Responsibility** — An independently-run competition inside a tournament (e.g. *Men's Doubles*,
*Women's Singles*, *Mixed Doubles U17*). **This is the real unit of competition.** Groups, stages,
brackets, standings and champions all belong to a category, not to the tournament.

**Important attributes**

- `id`, `tournamentId`, `name`, `code` (e.g. `MD`, `WS`)
- `discipline` — `SINGLES | DOUBLES`
- `format` — `GROUP_KNOCKOUT | SINGLE_ELIMINATION`
- `status` — a category-scoped lifecycle (see [tournament-lifecycle.md](tournament-lifecycle.md))
- `maxTeams`, `minTeams`
- `configurationId` — the effective `TournamentConfiguration` for this category

**Relationships**

- belongs to `Tournament`
- has one `TournamentConfiguration`
- has many `Registration`, `Team`, `Group`, `Stage`, `Match`
- has at most one `Bracket` per knockout stage
- has one derived `Champion` (resolved from the final match)

**Invariants**

- `(tournamentId, code)` unique
- `discipline = SINGLES` implies every `Team` in this category has exactly 1 player
- `discipline = DOUBLES` implies every `Team` in this category has exactly 2 players
- Cannot start a category whose confirmed team count is below `minTeams`
- A category's `format` is immutable once its first stage is activated

**Lifecycle**

`DRAFT -> REGISTRATION -> DRAW_COMPLETE -> GROUP_STAGE -> KNOCKOUT_STAGE -> COMPLETED`
(a `SINGLE_ELIMINATION` category skips `GROUP_STAGE`)

**Class:** Transactional

---

### 3.3 Player

**Responsibility** — A human competitor and a **global** master identity. Exists independently of
any single tournament *and of any single community*, so that history, identity, and club
affiliation survive across events and organisers. Any community may register any player.

**Important attributes** (shared, visible to every organiser)

- `id`, `fullName`, `displayName`
- `gradeLabel`, `gradeScheme` — informational grade (no eligibility engine yet)
- `city`, `country`
- current club, via `PlayerAffiliation` → `Club` (a club is not a community)

**Community-private attributes** (`CommunityPlayerProfile`, one per community)

- `contactEmail`, `contactPhone`, `birthDate`, `gender`, `notes` — visible only to that community's
  OWNER/ADMIN; never on shared, registration, team or public responses. Gender and birth date
  matter for future eligibility rules (e.g. Mixed Doubles, age groups); where such a rule reads
  them from is an open design question.

**Relationships**

- belongs to many `Team` (via `TeamMember`, which freezes an event-time snapshot)
- referenced by `Registration` (which captures an event-time snapshot)
- shared identity editable only by communities holding a `PlayerStewardship`

**Invariants**

- `fullName` required
- A player may appear in **at most one team per category** (no self-play, no double entry)
- A player may appear in multiple categories of the same tournament (e.g. MD + XD)
- PII fields are never returned by public API projections

**Lifecycle** — Long-lived reference record. Created on first registration, reusable forever.
Soft-deleted only; never hard-deleted once referenced by a completed match.

**Class:** Transactional (master / reference data)

---

### 3.4 Team / Pair

**Responsibility** — The competing unit within a category. A *Team* is what appears in a group,
plays a match, occupies a bracket slot, and can become champion. For singles it wraps one player;
for doubles it wraps a pair. **The engine only ever reasons about Teams — never about Players.**
This is deliberate: it makes singles and doubles the same problem.

**Important attributes**

- `id`, `categoryId`, `displayName` (derived default: `"Player A / Player B"`)
- `seed` — optional integer used by draw and bracket seeding
- `status` — `ACTIVE | WITHDRAWN | DISQUALIFIED`
- `withdrawnAt`, `withdrawalReason`
- `clubName` — denormalized for display and for club-separation draw constraints

**Relationships**

- belongs to `TournamentCategory`
- has 1..2 `Player` (via `TeamMember`)
- has at most one `GroupMembership`
- participates in many `Match`
- may occupy `BracketSlot`

**Invariants**

- Player count matches the category's `discipline`
- `seed` unique within category when present
- A `WITHDRAWN` team may not be assigned to new matches
- A team cannot be deleted once it has a `COMPLETED` match; it is withdrawn instead

**Lifecycle**

`(created from confirmed Registration) -> ACTIVE -> [WITHDRAWN | DISQUALIFIED] -> (archived with category)`

**Class:** Transactional

---

### 3.5 Registration

**Responsibility** — The request to enter a category, and the audit trail of its approval.
Separating `Registration` from `Team` is intentional: a registration may be rejected, waitlisted,
or cancelled *before* it ever becomes a competing entity.

**Important attributes**

- `id`, `categoryId`
- `status` — `PENDING | CONFIRMED | WAITLISTED | REJECTED | CANCELLED`
- `submittedAt`, `decidedAt`, `decidedBy`
- `playerRefs` — the 1–2 players being entered
- `paymentStatus` — `UNPAID | PAID | WAIVED` *(informational in V1, not a gate)*
- `notes`
- `teamId` — set when the registration is materialized into a Team

**Relationships**

- belongs to `TournamentCategory`
- references 1..2 `Player`
- produces at most one `Team`

**Invariants**

- Only a `CONFIRMED` registration may produce a `Team`
- A registration cannot be confirmed after the category's draw is complete (V1 rule)
- Confirmed registrations in a category may not exceed `maxTeams`
- Cancelling a registration whose team already played is forbidden — withdraw the team instead

**Lifecycle**

```
PENDING --> CONFIRMED --> (Team created)
   |
   +------> WAITLISTED --> CONFIRMED
   +------> REJECTED
   +------> CANCELLED
```

**Class:** Transactional

---

### 3.6 Stage

**Responsibility** — An ordered phase within a category. A stage is the unit that owns a format,
a rule set, a mutability lock, and a set of matches. Introducing `Stage` as a first-class entity
is what allows new formats to be added later without changing `Category`.

**Important attributes**

- `id`, `categoryId`, `sequence` (1, 2, 3 …), `name`
- `type` — `GROUP | KNOCKOUT` *(V1; extension point for `SWISS`, `PLAYOFF`, `CONSOLATION`)*
- `status` — `PENDING | ACTIVE | COMPLETED`
- `configSnapshot` — the frozen configuration this stage was activated with
- `activatedAt`, `completedAt`

**Relationships**

- belongs to `TournamentCategory`
- has many `Group` (if `GROUP`) or one `Bracket` (if `KNOCKOUT`)
- has many `Match`
- feeds the next stage via `QualificationRules`

**Invariants**

- `(categoryId, sequence)` unique
- Stage `n+1` may not be activated while stage `n` is not `COMPLETED` (V1 — no overlapping stages)
- Activating a stage **freezes** its `configSnapshot`; later config edits do not affect it
- A stage is `COMPLETED` only when every match in it is in a terminal state

**Lifecycle** `PENDING -> ACTIVE -> COMPLETED`

**Class:** Transactional (holds a Configuration snapshot)

---

### 3.7 Group

**Responsibility** — A round-robin pool inside a `GROUP` stage. Owns its member set, its matches,
and its standings table.

**Important attributes**

- `id`, `stageId`, `name` (`"A"`, `"B"`, …), `displayOrder`
- `status` — `PENDING | IN_PROGRESS | COMPLETED`

**Relationships**

- belongs to `Stage`
- has many `GroupMembership`
- has many `Match`
- produces a derived `Standings` table

**Invariants**

- `(stageId, name)` unique
- A group must contain at least 2 active teams to generate matches
- Group is `COMPLETED` when all its matches are terminal
- Group size must match the configured `teamsPerGroup`, except for remainder groups when the
  team count is not evenly divisible (see [tournament-rules.md](tournament-rules.md))

**Lifecycle** `PENDING -> IN_PROGRESS -> COMPLETED`

**Class:** Transactional (membership is transactional; standings are derived)

---

### 3.8 GroupMembership

**Responsibility** — The assignment of one team to one group, and the record of *how* it got there
(draw result, manual placement, replacement). Modelled explicitly rather than as a foreign key on
`Team` so that draws are auditable and re-drawable.

**Important attributes**

- `id`, `groupId`, `teamId`
- `position` — stable slot index inside the group (1..N), used for deterministic fixture ordering
- `assignmentMethod` — `RANDOM | SEEDED | MANUAL | REPLACEMENT`
- `assignedAt`, `assignedBy`

**Relationships** — links `Group` and `Team`

**Invariants**

- A team belongs to **at most one group per stage**
- `(groupId, position)` unique
- `(stageId, teamId)` unique — enforced via the group's stage
- Membership is immutable once the group has a `COMPLETED` match (replacement requires an
  audited admin correction)

**Class:** Transactional

---

### 3.9 Match

**Responsibility** — The central transactional entity: a single contest between two teams, its
schedule, its state machine, and its outcome. **A Match is the atomic unit of truth for results.**
Standings and brackets are both derived from matches.

**Important attributes**

- `id`, `categoryId`, `stageId`
- `groupId` *(nullable — set for group matches)*
- `bracketSlotId` *(nullable — set for knockout matches)*
- `roundLabel` — `"Group A - R1"`, `"Quarter Final"`, `"Final"`
- `homeTeamId`, `awayTeamId` *(nullable in knockout until propagation fills them)*
- `courtId`, `scheduledAt`, `startedAt`, `completedAt`
- `status` — `SCHEDULED | READY | IN_PROGRESS | COMPLETED | CANCELLED`
- `resultType` — `NORMAL | WALKOVER | RETIREMENT | DISQUALIFICATION | NO_RESULT`
- `winnerTeamId` *(nullable until terminal)*
- `homeSetsWon`, `awaySetsWon` — denormalized set tally
- `scoringRulesSnapshot` — the scoring rules **frozen at match creation**
- `assignedScorerId`
- `revision` — monotonically increasing integer bumped on every mutation (realtime reconciliation)

**Relationships**

- belongs to `Stage`, optionally `Group` or `BracketSlot`
- references two `Team`
- has many `MatchSet`
- has many `MatchEvent` *(append-only history: started, set completed, corrected, …)*

**Invariants**

- `homeTeamId != awayTeamId`
- Both teams belong to the same `categoryId`
- `winnerTeamId` must be one of the match's two teams
- `status = COMPLETED` implies `winnerTeamId` is set **and** `resultType` is set
- `resultType = NORMAL` implies set scores satisfy the match's `scoringRulesSnapshot`
- `resultType = WALKOVER` implies zero or synthetic sets only (see [scoring-rules.md](scoring-rules.md))
- Scores may only be written while `status = IN_PROGRESS` (except audited admin correction)
- A match's `scoringRulesSnapshot` is immutable after creation

**Lifecycle**

```
SCHEDULED --> READY --> IN_PROGRESS --> COMPLETED
    |           |            |
    +-----------+------------+--> CANCELLED
```

Terminal states: `COMPLETED`, `CANCELLED`. See [tournament-lifecycle.md](tournament-lifecycle.md)
for the full guarded transition table.

**Class:** Transactional

---

### 3.10 MatchSet

**Responsibility** — One game/set within a match. Holds the raw point score that everything else
is computed from. **This is the lowest-level fact in the system.**

**Important attributes**

- `id`, `matchId`, `setNumber` (1-based)
- `homeScore`, `awayScore`
- `status` — `IN_PROGRESS | COMPLETED`
- `winnerTeamId` *(nullable until completed)*
- `startedAt`, `completedAt`

**Relationships** — belongs to `Match`

**Invariants**

- `(matchId, setNumber)` unique
- `setNumber` is contiguous from 1 — no gaps
- Scores are non-negative
- A completed set must satisfy the match's scoring rules (target, win-by, cap)
- A new set may not start while a previous set is `IN_PROGRESS`
- Sets may not be created beyond `bestOf` for the match

**Lifecycle** `IN_PROGRESS -> COMPLETED` (no reopening except audited correction)

**Class:** Transactional

---

### 3.11 Court

**Responsibility** — A physical playing surface. Used for scheduling, for scorer assignment, and
for the "what is happening right now" public view.

**Important attributes**

- `id`, `tournamentId`, `name` (`"Court 1"`), `displayOrder`
- `status` — `AVAILABLE | IN_USE | UNAVAILABLE`

**Relationships**

- belongs to `Tournament`
- referenced by many `Match`

**Invariants**

- `(tournamentId, name)` unique
- **At most one match may be `IN_PROGRESS` on a court at a time** — a hard scheduling invariant
- A court cannot be deleted while referenced by a non-terminal match

**Class:** Configuration (venue setup) with a transactional `status`

---

### 3.12 Bracket

**Responsibility** — The knockout tree for a `KNOCKOUT` stage. Owns the tree's shape (size, number
of rounds, bye placement) independently of who is in it.

**Important attributes**

- `id`, `stageId`
- `size` — the power-of-two slot count (8, 16, 32 …)
- `roundCount` — `log2(size)`
- `seedingStrategy` — `STANDARD_SEEDED | CROSS_GROUP | RANDOM | MANUAL`
- `thirdPlaceMatch` — boolean
- `status` — `PENDING | ACTIVE | COMPLETED`

**Relationships**

- belongs to `Stage`
- has many `BracketRound`
- has many `BracketSlot`

**Invariants**

- `size` is a power of two and `size >= 2`
- `size >= number of qualified teams` (shortfall is filled with byes)
- Structure (rounds and slot links) is immutable once the bracket is `ACTIVE`

**Lifecycle** `PENDING -> ACTIVE -> COMPLETED`

**Class:** Derived structure (generated) + Configuration (seeding strategy)

---

### 3.13 BracketRound

**Responsibility** — One horizontal layer of the bracket. Exists to give rounds names, ordering,
and a completion state that the UI and the propagation engine can both rely on.

**Important attributes**

- `id`, `bracketId`, `roundNumber` (1 = first round played)
- `name` — `"Round of 16"`, `"Quarter Final"`, `"Semi Final"`, `"Final"` (auto-derived, overridable)
- `slotCount` — teams entering this round
- `status` — `PENDING | IN_PROGRESS | COMPLETED`

**Relationships** — belongs to `Bracket`; has many `BracketSlot`; has many `Match`

**Invariants**

- `(bracketId, roundNumber)` unique
- `slotCount` halves each round: `size / 2^(roundNumber-1)`
- Round `n+1` matches cannot start until their feeding round-`n` matches are terminal

**Class:** Derived

---

### 3.14 BracketSlot

**Responsibility** — A single position in the tree that a team can occupy, plus the wiring that
says where its winner goes next. **Slots are the mechanism of winner propagation.** Modelling the
tree as slots-with-links (rather than recomputing pairings) makes propagation a pure, testable
function.

**Important attributes**

- `id`, `bracketId`, `roundId`, `slotIndex` (position within the round)
- `teamId` *(nullable — empty until filled by seeding or propagation)*
- `sourceType` — `QUALIFIER | BYE | WINNER_OF | LOSER_OF` *(`LOSER_OF` reserved for 3rd-place match)*
- `sourceRef` — e.g. `{ groupId, rank: 1 }` for a qualifier, or `{ matchId }` for `WINNER_OF`
- `feedsIntoSlotId` — the slot this slot's winner advances to
- `isBye` — boolean
- `seedNumber` — seeding position used to place this slot

**Relationships**

- belongs to `Bracket`, `BracketRound`
- optionally references a `Team`
- self-references another `BracketSlot` via `feedsIntoSlotId`

**Invariants**

- `(bracketId, roundId, slotIndex)` unique
- `feedsIntoSlotId` must point to a slot in `roundNumber + 1`; the final's slot has `null`
- Exactly two slots feed into any non-first-round slot
- A team occupies at most one slot per round
- `isBye = true` implies `teamId` is null and its opponent advances automatically
- Slot occupancy is **derived**: reproducible from qualification results + match results

**Lifecycle** `EMPTY -> OCCUPIED -> RESOLVED` (its match reached a terminal state)

**Class:** Derived (materialized for query performance)

---

### 3.15 TournamentConfiguration

**Responsibility** — The complete, versioned rule set that drives the engine for a category.
This is the entity that makes the system generic. **Nothing in the engine reads a literal rule
value from anywhere else.**

**Important attributes**

- `id`, `tournamentId`, `categoryId` *(nullable — a tournament-level default)*
- `version` — bumped on every saved edit
- `format` — `GROUP_KNOCKOUT | SINGLE_ELIMINATION`
- `groupStage` — `{ enabled, groupCount, teamsPerGroup, matchesPerOpponent, groupSizePolicy }`
- `qualification` — `{ topNPerGroup, includeBestThirds, bestThirdCount, seedingStrategy }`
- `knockout` — `{ enabled, bracketSizePolicy, byePolicy, thirdPlaceMatch }`
- `scoring` — see `ScoringRules`
- `standings` — see `StandingsRules`
- `draw` — `{ method, separateSameClub, useSeeds, seedCount }`
- `lockedAt` — set when the governed stage activates

**Relationships**

- belongs to `Tournament`, optionally scoped to `TournamentCategory`
- embedded/snapshotted into `Stage.configSnapshot` and `Match.scoringRulesSnapshot`

**Invariants**

- Must validate against the configuration schema (Zod) before being saved
- Cross-field validity: `groupCount * teamsPerGroup` must be reconcilable with the confirmed team
  count under the chosen `groupSizePolicy`
- `qualification.topNPerGroup <= groupStage.teamsPerGroup`
- `format = SINGLE_ELIMINATION` implies `groupStage.enabled = false`
- Immutable once `lockedAt` is set; further changes require a new `version`

**Lifecycle** `DRAFT -> VALIDATED -> LOCKED (on stage activation) -> ARCHIVED`

**Class:** Configuration

---

### 3.16 ScoringRules

**Responsibility** — Defines how a single match is won. Owned by `TournamentConfiguration`,
snapshotted onto each `Match`.

**Important attributes**

- `bestOf` — odd integer (1, 3, 5)
- `pointsToWin` — e.g. 21
- `winBy` — e.g. 2
- `maxPoints` — hard cap, e.g. 30 (`null` = no cap)
- `decidingSetRules` — optional override for the final set
- `walkoverPolicy` — how a walkover is recorded for standings purposes
- `retirementPolicy` — how a retirement is recorded

**Invariants**

- `bestOf` is odd and `>= 1`
- `pointsToWin >= 1`, `winBy >= 1`
- `maxPoints = null` **or** `maxPoints >= pointsToWin`
- `setsToWin = ceil(bestOf / 2)` — always derived, never stored independently

**Class:** Configuration — full semantics in [scoring-rules.md](scoring-rules.md)

---

### 3.17 StandingsRules

**Responsibility** — Defines how a group table is built and ordered.

**Important attributes**

- `pointsPerWin`, `pointsPerLoss`, `pointsPerWalkoverWin` *(match-points model; may be unused if
  ranking is purely by wins)*
- `tieBreakers` — an **ordered array** of tie breaker identifiers
- `countWalkoverPoints` — whether walkover scorelines contribute to point differentials
- `countRetirementPoints` — whether a retired match's points count
- `unresolvedTiePolicy` — `MANUAL_DECISION | DRAW_LOT_RECORDED` (V1 uses `MANUAL_DECISION`)

**Invariants**

- `tieBreakers` must be non-empty and contain no duplicates
- Every identifier must be a tie breaker the engine implements
- Order is significant and is applied strictly left-to-right

**Class:** Configuration — full semantics in [standings-and-tiebreakers.md](standings-and-tiebreakers.md)

---

### 3.18 QualificationRules

**Responsibility** — Defines who advances from one stage to the next, and in what seeded order.

**Important attributes**

- `topNPerGroup` — e.g. 2
- `includeBestThirds`, `bestThirdCount` — for brackets that need filling
- `bestThirdComparisonRules` — how to compare teams across groups fairly
- `seedingStrategy` — `CROSS_GROUP | STANDARD_SEEDED | RANDOM | MANUAL`
- `byePolicy` — `TOP_SEEDS | RANDOM | MANUAL`

**Invariants**

- `topNPerGroup >= 1` and `<= teamsPerGroup`
- Total qualifiers = `groupCount * topNPerGroup + bestThirdCount`
- Total qualifiers must be `>= 2`
- Cross-group comparison must only use metrics that remain comparable when groups have unequal sizes

**Class:** Configuration — full semantics in [knockout-rules.md](knockout-rules.md)

---

### 3.19 Standings *(derived)*

**Responsibility** — The ordered table for a group. **It is never stored as authored data.**

**Attributes (computed per team)**

- `played`, `wins`, `losses`
- `setsWon`, `setsLost`, `setDifference`
- `pointsFor`, `pointsAgainst`, `pointDifference`
- `matchPoints` (if the match-points model is in use)
- `rank`, `isTied`, `tieGroupId`
- `qualificationStatus` — `QUALIFIED | ELIMINATED | UNDECIDED | TIE_UNRESOLVED`

**Invariants**

- Computed only from terminal matches within the group
- Deterministic: identical inputs always produce an identical table
- `rank` is dense and 1-based; genuinely tied teams share a `tieGroupId` until resolved

**Class:** Derived (materialized as a snapshot for read performance — see
[database-design.md](../database/database-design.md))

---

### 3.20 Supporting Entities

| Entity | Responsibility | Class |
|---|---|---|
| `TeamMember` | Join between `Team` and `Player`, with `position` (1 or 2) | Transactional |
| `MatchEvent` | Append-only log of everything that happened in a match (set started, score corrected, retirement declared). Powers replay, audit, and realtime | Transactional |
| `AuditLogEntry` | Append-only record of every administrative action: actor, action, entity, before/after, reason | Transactional |
| `TieBreakDecision` | An admin's recorded manual resolution of an unresolvable tie. **Becomes an input to the engine**, preserving determinism | Transactional |
| `User` | An identity only — no role of its own. Authority is granted per community via `CommunityMembership` and per tournament/match/court via `ScorerAssignment` (multi-community migration; the engine still has no concept of either) | Transactional |
| `Community` | The tenant boundary a `Tournament` belongs to. Purely an application/API-layer concept — the engine has no notion of it | Transactional |
| `CommunityMembership` | A user's role (`OWNER`/`ADMIN`/`MEMBER`) within one community; the same user may hold different roles in different communities | Transactional |
| `ScorerAssignment` | Which scorer may operate which match or court | Transactional |

---

## 4. Relationship Overview

```
Tournament
 |- Court (many)
 |- TournamentConfiguration (default)
 +- TournamentCategory (many)
      |- TournamentConfiguration (effective)
      |- Registration (many) --> Team
      |- Team (many) -- TeamMember (1..2) --> Player
      +- Stage (many, ordered)
           |- [GROUP]     Group (many)
           |                |- GroupMembership (many) --> Team
           |                |- Match (many)
           |                +- <Standings> (derived)
           +- [KNOCKOUT]  Bracket (one)
                            |- BracketRound (many)
                            |    +- BracketSlot (many) --> Team
                            +- Match (many)

Match --> MatchSet (many)
Match --> MatchEvent (many, append-only)
Match --> Court
```

---

## 5. Aggregate Boundaries

The engine treats the following as **consistency boundaries** — a single command never spans two
of them without an explicit orchestration step:

| Aggregate | Root | Contains | Why |
|---|---|---|---|
| **Match** | `Match` | `MatchSet`, `MatchEvent` | Scoring must be atomic and serialized per match |
| **Group** | `Group` | `GroupMembership` | Draw results must be atomic |
| **Bracket** | `Bracket` | `BracketRound`, `BracketSlot` | Propagation must be atomic across the tree |
| **Category** | `TournamentCategory` | `Stage`, config snapshot | Stage transitions must be atomic |
| **Registration** | `Registration` | — | Independent approval workflow |

Cross-aggregate effects (a completed match changing standings and then a bracket slot) are handled
by the **application layer** orchestrating engine calls inside one database transaction — never by
entities reaching into each other.

---

## 6. What the Engine Is Allowed to Know

The tournament engine is a pure TypeScript module. It may know about:

- the entity **shapes** above (as plain types)
- configuration values
- deterministic algorithms (draw, fixture generation, standings, propagation)

It may **not** know about:

- PostgreSQL, Drizzle, SQL, transactions
- Express, HTTP, `req`/`res`, cookies, auth
- Next.js, React, the DOM, `window`, `localStorage`
- `Date.now()`, `Math.random()`, `crypto.randomUUID()` — all non-determinism is **injected**
  (a clock and a seeded RNG are passed in)

This constraint is what makes the engine independently testable, and is enforced by lint rules and
package boundaries. See [architecture.md](../architecture/architecture.md).
