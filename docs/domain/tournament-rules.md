# Tournament Rules & Configuration

> Status: Draft v1
> Scope: the configuration surface, how groups and matches are generated, and what is allowed to
> change when.

---

## 1. Principle

> **Every tournament rule is data. The engine is the interpreter.**

If a reviewer can find a number like `4`, `21`, `2`, or `30` inside engine logic, that is a defect.
The only constants permitted in the engine are mathematical ones (e.g. `2` in `log2`) and the
identifiers of algorithms.

The configuration below is described as a TypeScript-shaped structure for clarity. It is **not an
implementation** — it is the contract that the Zod schema and the database column will both encode.

---

## 2. Configuration Schema (conceptual)

```ts
TournamentConfiguration {
  version: number

  format: 'GROUP_KNOCKOUT' | 'SINGLE_ELIMINATION'

  groupStage: {
    enabled: boolean
    groupCount: number              // e.g. 4
    teamsPerGroup: number           // e.g. 4  (target size)
    matchesPerOpponent: number      // 1 = single round robin, 2 = double
    groupSizePolicy: 'STRICT' | 'BALANCED_REMAINDER'
    orderingMethod: 'CIRCLE' | 'MANUAL'
  }

  qualification: {
    topNPerGroup: number            // e.g. 2
    includeBestThirds: boolean      // default false
    bestThirdCount: number          // default 0
    bestThirdComparison: TieBreakerId[]
    normaliseAcrossUnequalGroups: boolean  // per-match averages when group sizes differ
  }

  knockout: {
    enabled: boolean
    bracketSizePolicy: 'NEXT_POWER_OF_TWO' | 'EXACT'
    byePolicy: 'TOP_SEEDS' | 'RANDOM' | 'MANUAL'
    seedingStrategy: 'CROSS_GROUP' | 'STANDARD_SEEDED' | 'RANDOM' | 'MANUAL'
    thirdPlaceMatch: boolean
  }

  scoring: ScoringRules            // see scoring-rules.md
  standings: StandingsRules        // see standings-and-tiebreakers.md

  draw: {
    method: 'RANDOM_SEEDED' | 'RANDOM_PURE' | 'MANUAL'
    useSeeds: boolean
    seedCount: number              // how many teams are protected seeds
    separateSameClub: boolean      // best-effort constraint
  }

  schedule: {
    matchDurationMinutes: number
    bufferMinutes: number
    autoAssignCourts: boolean
  }
}
```

---

## 3. Default Example Configuration

> **This is an example payload, not business logic.** It exists to seed a "Men's Doubles" demo and
> to give tests a realistic fixture. No engine branch may test for these values.

```json
{
  "format": "GROUP_KNOCKOUT",
  "groupStage": {
    "enabled": true,
    "groupCount": 4,
    "teamsPerGroup": 4,
    "matchesPerOpponent": 1,
    "groupSizePolicy": "BALANCED_REMAINDER",
    "orderingMethod": "CIRCLE"
  },
  "qualification": {
    "topNPerGroup": 2,
    "includeBestThirds": false,
    "bestThirdCount": 0,
    "bestThirdComparison": ["WINS", "SET_DIFFERENCE", "POINT_DIFFERENCE"],
    "normaliseAcrossUnequalGroups": true
  },
  "knockout": {
    "enabled": true,
    "bracketSizePolicy": "NEXT_POWER_OF_TWO",
    "byePolicy": "TOP_SEEDS",
    "seedingStrategy": "CROSS_GROUP",
    "thirdPlaceMatch": false
  },
  "scoring": {
    "bestOf": 3,
    "pointsToWin": 21,
    "winBy": 2,
    "maxPoints": 30,
    "decidingSetRules": null,
    "walkoverPolicy": "CREDIT_MINIMUM_WIN",
    "retirementPolicy": "KEEP_PLAYED_SETS"
  },
  "standings": {
    "pointsPerWin": 1,
    "pointsPerLoss": 0,
    "tieBreakers": [
      "HEAD_TO_HEAD",
      "SET_DIFFERENCE",
      "POINT_DIFFERENCE",
      "POINTS_FOR"
    ],
    "countWalkoverPoints": false,
    "countRetirementPoints": true,
    "unresolvedTiePolicy": "MANUAL_DECISION"
  },
  "draw": {
    "method": "RANDOM_SEEDED",
    "useSeeds": true,
    "seedCount": 4,
    "separateSameClub": true
  }
}
```

Resulting shape: 4 groups × 4 teams = 16 teams, top 2 advance = 8 qualifiers, bracket size 8
(Quarter Final → Semi Final → Final), best of 3 to 21, win by 2, cap 30.

---

## 4. Configuration Validation Rules

Validation runs in **two tiers**. Both live in the shared validation package so the frontend and
the API enforce identical rules.

### Tier 1 — Structural (pure schema)

- types, ranges, enum membership
- `bestOf` odd and positive
- `maxPoints >= pointsToWin` when not null
- `tieBreakers` non-empty, no duplicates, all known identifiers
- `topNPerGroup >= 1`

### Tier 2 — Contextual (schema + current tournament state)

Requires knowledge of the confirmed team count:

| Check | Rule |
|---|---|
| Capacity | `groupCount * teamsPerGroup >= confirmedTeams` (STRICT requires exact equality) |
| Minimum viability | `confirmedTeams >= groupCount * 2` |
| Qualification sanity | `topNPerGroup <= min(actual group sizes)` |
| Bracket sanity | `totalQualifiers >= 2` |
| Bracket fit | `bracketSize >= totalQualifiers` |
| Format coherence | `SINGLE_ELIMINATION` requires `groupStage.enabled = false` and `knockout.enabled = true` |
| Lock check | the governing stage must not be `ACTIVE` or `COMPLETED` |

Tier 2 failures are **warnings during DRAFT** and **hard errors at stage activation**. This lets an
admin build a configuration before registration has closed.

---

## 5. Group Generation

**Question resolved: how are groups generated?**

### 5.1 Sizing

Given `confirmedTeams = T` and `groupCount = G`:

- `STRICT` — requires `T = G * teamsPerGroup` exactly; otherwise activation is refused with a clear
  error telling the admin the expected count.
- `BALANCED_REMAINDER` *(default)* — distribute as evenly as possible:
  `base = floor(T / G)`, `remainder = T mod G`. The first `remainder` groups get `base + 1` teams.

Unequal group sizes are legal but they change comparability across groups. The engine flags this and
the standings layer switches "best third" comparisons to per-match averages
(see [standings-and-tiebreakers.md](standings-and-tiebreakers.md) §7).

### 5.2 Draw Methods

| Method | Behaviour |
|---|---|
| `MANUAL` | Admin places every team explicitly. Engine only validates the result. |
| `RANDOM_PURE` | Uniform shuffle of all teams, then fill groups in order. |
| `RANDOM_SEEDED` *(default)* | Seeds are distributed first, then the rest are drawn randomly. |

### 5.3 Seeded Snake Distribution

`RANDOM_SEEDED` places protected seeds using serpentine ("snake") order so that the strongest teams
cannot meet in the group stage:

```
Seeds 1..4 across 4 groups:   A1  B1  C1  D1
Seeds 5..8 reversed:          D2  C2  B2  A2
Seeds 9..12 forward again:    A3  B3  C3  D3
```

Teams without a seed are shuffled with the seeded RNG and fill the remaining positions in order.

### 5.4 Club Separation

When `separateSameClub = true`, the draw applies a **best-effort** constraint: when placing a team,
prefer a group that does not already contain a team from the same club. If no such group has
capacity, the constraint is dropped for that team and a warning is attached to the draw result.

This is deliberately best-effort. A hard constraint can make a draw unsatisfiable, and an
unsatisfiable draw is a worse user experience than a documented compromise.

### 5.5 Determinism

Every random draw consumes a **seeded PRNG** initialised from `Tournament.drawSeed` combined with
the stage id. Consequences:

- The same tournament state always produces the same draw.
- A draw can be replayed in a test with no mocking.
- "Re-draw" is an explicit admin action that increments a draw nonce (stored, audited) so the new
  result is also reproducible.

---

## 6. Match Generation

**Question resolved: how are matches generated?**

### 6.1 Round Robin (Group Stage)

Fixtures are generated with the **circle method** (Berger tables), which produces a balanced
schedule where every team plays once per round.

For a group of `n` teams (a virtual "bye" team is added when `n` is odd):

1. Fix position 1; rotate the remaining `n-1` positions each round.
2. Round count = `n - 1` (for `matchesPerOpponent = 1`).
3. Matches per team = `n - 1`; total matches per group = `n * (n - 1) / 2`.
4. Pairings involving the virtual bye team are discarded.

When `matchesPerOpponent = 2`, the whole cycle is repeated with home/away swapped, giving
`n * (n - 1)` matches.

**Properties the generator must guarantee:**

- every unordered pair meets exactly `matchesPerOpponent` times
- no team appears twice in the same round
- output order is deterministic for a given membership ordering
- `GroupMembership.position` — not team id, not insertion order — drives the algorithm, so the
  fixture list is stable even if teams are re-created

**Default example:** a 4-team group produces 6 matches across 3 rounds:

```
Round 1:  P1 v P4 , P2 v P3
Round 2:  P1 v P3 , P4 v P2
Round 3:  P1 v P2 , P3 v P4
```

### 6.2 Knockout

Knockout matches are generated from the **bracket structure**, not from a pairing algorithm.
Creating the bracket creates every round, every slot, and every slot-to-slot link up front.
Matches for round 1 are created immediately; later-round matches are created with null teams and
filled by propagation. See [knockout-rules.md](knockout-rules.md).

### 6.3 Scheduling

Match generation and scheduling are **separate concerns**. Generation produces the fixture list;
scheduling assigns `courtId` and `scheduledAt`.

What the code does (Phase S1, verified against the implementation):

- an admin books a fixture's court and/or time (`PATCH /admin/matches/:id/schedule`), or lays out a
  whole category with `POST /admin/categories/:id/schedule/auto`: fixtures in `matchNumber` order,
  dealt round-robin across the chosen courts, one slot per `matchDurationMinutes + bufferMinutes`
  (there is no `schedule {}` configuration block; the request carries these values)
- every booking is validated by `@tournament/scheduler` against the whole tournament before it is
  written; an auto-schedule plan is accepted or refused as a whole
- the engine never blocks on scheduling — an unscheduled match is still playable

Hard scheduling invariants for planned bookings (application layer, under one lock per tournament):

- a court takes one booking at a time, with the tournament's `bufferMinutes` of changeover between
  two bookings; a booking lasts the category's `matchDurationMinutes` (else the tournament's), times
  the number of rubbers for a TEAM tie (played in turn on the tie's court). The duration is captured
  on the booking when it is written (`plannedDurationMinutes`) and never changes afterwards;
  bookings written before Phase S2 have none and use the current estimate
- a player has at least the tournament's `minRestMinutes` between two bookings (default 20 for new
  tournaments; 0 for tournaments created before Phase S2 until an organiser changes it)
- when the tournament has sessions, a booking lies entirely inside one session (no sessions: any
  time); a booking never overlaps one of its court's closures
- a schedule-locked booking is never moved by any scheduling write until it is unlocked
- a **player** is never in two overlapping bookings, across every category — singles players and
  doubles pairs from `team_members`, TEAM squads from their whole roster
- a knockout match is booked only after every still-open match feeding it has a time, and starts
  no earlier than their planned end; a finished feeder no longer constrains it
- only `SCHEDULED`/`READY` fixtures may be moved; rubbers follow their tie and are never booked alone
- a court must belong to the match's tournament and not be closed

Live invariants (database and application layer, unchanged):

- a court hosts at most one `IN_PROGRESS` match
- a team is never in two `IN_PROGRESS` matches

Generated drafts (Phase S3). An organiser can ask the solver for a proposed schedule:
`POST /admin/tournaments/:id/schedule-runs`. The result is a DRAFT run beside the schedule; it
never writes a booking, and applying it is Phase S4.

What the solver guarantees:
- every hard invariant above holds for every fixture it places;
- locked and in-progress bookings are kept exactly, and fixtures of other categories keep theirs;
- nothing is placed outside the sessions, or outside `[startAt, endAt)` when there are none;
- with `keepExistingBookings`, every booking is kept and only unbooked fixtures are placed.

Placement order and preferences:
- **Order:** earlier rounds first, then match number, then the longer knockout chain.
- **Objective:** a lexicographic trade-off. It places as many fixtures as it can, then minimises weighted lateness of the last match, court idle time, players' waiting beyond the minimum rest, and uneven court use.

Two kinds of knockout participants are treated differently:
- **Known:** players already known in a knockout match are hard participants.
- **Possible:** players who may advance into a match are kept apart where the plan allows (the default). Where it does not, they are reported as warnings, never as guaranteed-free.

Unplaced fixtures:
- Every fixture it cannot place is listed with reasons in Indonesian.
- A reason is marked **pasti** (`PROVEN`) only when no schedule of these inputs could place the fixture: for example, a fixture longer than every remaining session.
- Otherwise the reason describes what blocks the fixture in the plan found (`HEURISTIC`).

The plan is never claimed to be optimal.

Applying a draft (Phase S4). An organiser reviews a run against the live schedule (preview), may
check it (validate), and applies it as a whole:
`POST /admin/schedule-runs/:id/apply` with the schedule revision they reviewed.

Apply is all or nothing:
- Every booking of the run is written in one transaction.
- Otherwise nothing is written, and the run stays a draft.

The rules:
- **Partial runs:** a run that leaves fixtures unplaced is not applied. Adding sessions or courts and generating again is the way forward. Applying only the placed part is not offered: it would need an explicit decision about the unplaced fixtures' current bookings.
- **Stale runs:** a run planned from different inputs is refused, and must be regenerated. Different inputs include:
  - a booking, lock, session, closure, court, duration, rest or buffer change;
  - a match that has started, finished or been cancelled;
  - knockout advancement that has filled in a player.
- **Re-checking:** every hard invariant above is re-checked against the live players, rosters, bracket, courts and sessions at the moment of applying.
- **Locked and in-progress bookings:** always kept exactly as they are.
- **Possible knockout-winner clashes:** the organiser has to acknowledge them explicitly. They stay advisories: the schedule is not claimed clash-free for players who are not known yet.
- **Revision:** applying moves the schedule revision once, and only when a booking changed.
- **Decided once:** a run is applied or discarded once. A second attempt changes nothing.
- **Scoring:** never blocked by a draft.

Not yet enforced: group-round ordering (the solver places earlier rounds first, as a preference only), and per-round durations (a possible extension: S2 keeps
one estimate per category).

---

## 7. Formats Supported in V1

### 7.1 GROUP_KNOCKOUT

```
Registration -> Draw -> Group Stage (round robin) -> Standings
   -> Qualification -> Knockout (single elimination) -> Final -> Champion
```

Two stages: `sequence 1 = GROUP`, `sequence 2 = KNOCKOUT`.

### 7.2 SINGLE_ELIMINATION

```
Registration -> Seeding -> Knockout -> Final -> Champion
```

One stage: `sequence 1 = KNOCKOUT`. Participants come from confirmed teams directly instead of from
qualification; `seedingStrategy` is typically `STANDARD_SEEDED` or `RANDOM`.

**Not implemented in V1:** double elimination, Swiss, league/season, consolation brackets,
team-vs-team ties (multiple matches per encounter), other sports.

---

## 8. Extension Points

The design reserves these seams so future formats do not require a rewrite:

| Seam | How it extends |
|---|---|
| `Stage.type` | New enum member (`SWISS`, `DOUBLE_ELIMINATION`, `CONSOLATION`) with its own generator |
| `StageGenerator` interface | `generateStructure(config, participants, rng)` — one implementation per stage type |
| `FixtureGenerator` interface | `generateMatches(structure, config)` — circle method is one implementation |
| `StandingsCalculator` interface | Round-robin ranking is one implementation; Swiss/Buchholz would be another |
| `TieBreaker` registry | Tie breakers are named, registered functions — add one without touching the sorter |
| `QualificationResolver` interface | Maps a finished stage to a seeded participant list for the next stage |
| `BracketSlot.sourceType` | `LOSER_OF` already reserved, which is what a losers' bracket needs |
| `Match.resultType` | New terminal outcomes can be added without changing the state machine shape |

A new format is therefore: one `Stage.type` value + a `StageGenerator` + a `StandingsCalculator` +
a `QualificationResolver`. Nothing in the API, database core, or UI shell needs to change shape.

---

## 9. When Configuration Can Change

**Question resolved: when can tournament configuration be changed?**

Configuration mutability is **scoped to the stage it governs**, not to the tournament as a whole.
This is the key decision — a global "locked / unlocked" flag is too coarse for a multi-category event.

| Tournament / stage state | Group config | Qualification config | Knockout config | Scoring config |
|---|---|---|---|---|
| `DRAFT` / `REGISTRATION_OPEN` | Free | Free | Free | Free |
| `REGISTRATION_CLOSED`, draw not run | Free | Free | Free | Free |
| Group stage `ACTIVE` | **Locked** | Free | Free | Locked for existing matches |
| Group stage `COMPLETED` | **Locked** | **Locked** | Free | Locked |
| Knockout `ACTIVE` | Locked | Locked | **Locked** | Locked for existing matches |
| Tournament `COMPLETED` | Locked | Locked | Locked | Locked |

Mechanisms that make this work:

1. **Stage config snapshot** — activating a stage copies the effective configuration into
   `Stage.configSnapshot`. The stage reads its snapshot forever after.
2. **Match scoring snapshot** — creating a match copies the scoring rules into
   `Match.scoringRulesSnapshot`. Changing scoring config later never rewrites a played match.
3. **Versioning** — editing a locked configuration creates a new `version` that applies only to
   stages activated afterwards.

**Override path:** an admin may force a change to a locked configuration via an explicit
`POST /configuration/override` action requiring a written reason. The system records an audit entry,
invalidates affected derived data, and recomputes standings and bracket propagation. This is a
deliberate escape hatch for real-world mistakes — real tournaments do get misconfigured — but it is
loud, audited, and never silent.

---

## 10. When a Tournament Becomes Immutable

**Question resolved: when does a tournament become immutable?**

A tournament becomes **functionally immutable** when its status reaches `COMPLETED`, which requires
every category to be `COMPLETED`, which requires every match to be terminal and every champion
resolved.

After that point:

- All write endpoints reject mutations with `409 TOURNAMENT_COMPLETED`.
- Public read endpoints are served from a stable projection and may be cached aggressively.
- Derived data is frozen: standings and brackets are no longer recomputed on read.

**The one exception** is the audited correction path:

```
POST /api/v1/admin/tournaments/:id/reopen   { reason }
```

This moves the tournament back to `IN_PROGRESS`, writes an audit entry, and marks the tournament
`hasBeenReopened = true` (permanently, and visible in admin views). Corrections are then made
normally and the tournament is completed again.

V1 does not implement digital signing, result publication locks, or federation-grade attestation.
That is deliberate scope control, and is listed as an extension point rather than a gap.
