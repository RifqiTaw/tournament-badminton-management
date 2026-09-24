# @tournament/domain

The pure badminton tournament engine.

**Zero runtime dependencies.** No database, no HTTP, no DOM, no ambient clock, no
`Math.random()`. Every exported function is deterministic: the same inputs always produce the
same output.

---

## 1. Purpose

This package owns the rules that decide who wins a set, who leads a group, who qualifies, and
who advances. Everything else in the system — Express, PostgreSQL, Next.js, Socket.IO — is a
delivery mechanism around it.

> **Configuration is data. The engine is the interpreter.**

There is no literal `4`, `21`, `2` or `30` in any rule. Running a different tournament means
passing a different `TournamentConfiguration`, never editing this package.

---

## 2. Architectural Boundary

### What the engine may know

- entity shapes as plain, readonly data
- configuration values
- deterministic algorithms

### What the engine may not know

| Forbidden | Why |
|---|---|
| PostgreSQL, Drizzle, SQL, transactions | persistence is the application layer's concern |
| Express, HTTP, `req`/`res`, auth | transport is the API layer's concern |
| Next.js, React, the DOM, `localStorage` | rendering is the frontend's concern |
| `Date.now()`, `new Date()` | time is injected through `Clock` |
| `Math.random()`, `crypto.randomUUID()` | randomness is injected through `SeededRng` |
| `process.env`, `console`, `fetch`, `fs` | the engine performs no I/O of any kind |

Enforced three ways, all checked in CI:

1. `"dependencies": {}` in `package.json`
2. `no-restricted-imports` / `no-restricted-globals` / `no-restricted-properties` ESLint rules
3. the test suite runs with no database, no server, no Docker and no infrastructure mocks

**The engine does not load, save, publish, or fetch anything.** It takes domain input and
returns domain output. The application layer orchestrates:

```
repository -> domain engine -> repository -> realtime event
```

---

## 3. Inputs and Outputs

Every entry point is a pure function. Expected failures are returned, not thrown:

```ts
type Result<T, E = DomainError> =
  | { ok: true;  value: T }
  | { ok: false; error: E };

interface DomainError {
  code: DomainErrorCode;   // stable and machine-readable, e.g. 'SET_NOT_WON'
  message: string;
  details?: Record<string, unknown>;
}
```

A thrown error from this package always indicates a bug, never a rule violation. `DomainErrorCode`
is the contract the API layer maps to HTTP statuses.

---

## 4. Modules

| Module | Responsibility |
|---|---|
| `config/` | Configuration types, the default example payload, two-tier validation |
| `scoring/` | Set and match win conditions, score validation, result-type contributions |
| `round-robin/` | Circle-method fixture generation |
| `draw/` | Group sizing, seeded snake distribution, club separation |
| `standings/` | Accumulation, the tie breaker registry, block re-partitioning |
| `qualification/` | Turning finished tables into a seeded participant list |
| `knockout/` | Bracket sizing, structure, seeding, byes, propagation, champion |
| `state-machines/` | Match, set, stage, category, tournament transitions; correction; config locking |
| `withdrawal/` | Withdrawal consequence planning |
| `support/` | `Result`, `SeededRng`, `Clock`, small collection helpers |
| `errors/` | `DomainError`, error codes, named constructors |
| `types/` | Entity shapes and enumerations |

---

## 5. Configuration

`TournamentConfiguration` is the single object that makes the engine generic:

```ts
{
  version, format,
  groupStage:    { enabled, groupCount, teamsPerGroup, matchesPerOpponent,
                   groupSizePolicy, orderingMethod },
  qualification: { topNPerGroup, includeBestThirds, bestThirdCount,
                   bestThirdComparison, normaliseAcrossUnequalGroups },
  knockout:      { enabled, bracketSizePolicy, byePolicy, seedingStrategy, thirdPlaceMatch },
  scoring:       { bestOf, pointsToWin, winBy, maxPoints, decidingSetRules,
                   walkoverPolicy, retirementPolicy },
  standings:     { pointsPerWin, pointsPerLoss, tieBreakers, countWalkoverPoints,
                   countRetirementPoints, unresolvedTiePolicy },
  draw:          { method, useSeeds, seedCount, separateSameClub }
}
```

`DEFAULT_EXAMPLE_CONFIGURATION` is an **example payload, not business logic**: 4 groups of 4,
top 2, bracket of 8, best of 3 to 21. It is a starting template and a test fixture. Nothing in
the engine treats it as privileged.

### Validation

```ts
validateStructure(config)                    // Tier 1: schema-level, no context needed
validateAgainstTeamCount(config, teamCount)  // Tier 2: returns the concrete plan
```

Tier 2 returns a `ConfigurationPlan` — group sizes, qualifier count, bracket size, bye count,
match counts — which is exactly what an admin preview shows before anything is committed.

---

## 6. Determinism

Non-determinism is injected, never ambient.

```ts
const rng = createSeededRng(tournament.drawSeed);
const stageRng = rng.fork('stage-1');    // independent, reproducible
```

Consequences:

- the same teams plus the same seed always produce the same draw
- a draw can be replayed in a test with no mocking
- a disputed draw can be re-derived and explained
- `RANDOM_SEEDED` tie breaking is a **recorded lot draw**, not an arbitrary sort

Time works the same way:

```ts
const clock = fixedClock('2026-09-20T09:00:00.000Z');
applyMatchCommand(match, { type: 'startMatch' }, { clock });
```

---

## 7. Examples

### Score a set

```ts
import { isSetWon, validateCompletedSetScore } from '@tournament/domain';

const rules = { pointsToWin: 21, winBy: 2, maxPoints: 30 };

isSetWon(21, 15, rules);  // true
isSetWon(21, 20, rules);  // false — margin below winBy
isSetWon(30, 29, rules);  // true  — the cap overrides winBy

const result = validateCompletedSetScore(21, 20, rules);
// { ok: false, error: { code: 'SET_NOT_WON', ... } }
```

### Drive a match

```ts
import { applyMatchCommand } from '@tournament/domain';

let m = unwrap(applyMatchCommand(match, { type: 'startMatch' }, { clock }));
m = unwrap(applyMatchCommand(m, { type: 'recordPoint', side: 'HOME' }, { clock }));
m = unwrap(applyMatchCommand(m, { type: 'updateSetScore', setNumber: 1, homeScore: 21, awayScore: 15 }, { clock }));
m = unwrap(applyMatchCommand(m, { type: 'completeSet' }, { clock }));
// Completing the deciding set completes the match automatically.
```

Every command returns a **new** match. Nothing mutates in place.

### Compute standings

```ts
const table = computeStandings({
  groupId: 'A',
  teams: groupTeams,
  matches: terminalMatches,
  standingsRules: config.standings,
  decisions: recordedTieBreakDecisions,
  topNPerGroup: config.qualification.topNPerGroup,
});

table.unresolvedTies;  // ties the engine refused to invent an order for
```

### Build and play a bracket

```ts
const sizing    = unwrap(calculateBracketSize(qualifiers.length, 'NEXT_POWER_OF_TWO'));
const structure = unwrap(generateBracketStructure(sizing.size, { thirdPlaceMatch: false }));
const placement = unwrap(placeParticipants({ qualifiers, size: sizing.size, strategy: 'CROSS_GROUP' }));

let bracket = unwrap(activateBracket(structure, placement.placements));   // byes cascade here
bracket = unwrap(propagateWinner(bracket, sourceSlotId, winnerTeamId));
const champion = resolveChampion(bracket);
```

---

## 8. Decisions Worth Knowing

These are the behaviours most likely to surprise a caller.

**Standings are derived.** `computeStandings` reads nothing but terminal matches, configuration
and recorded decisions. Correcting a score is a recomputation, not a patch.

**Unresolvable ties block.** When the configured chain is exhausted the engine marks the teams
tied and refuses to order them. It never falls back to team id or insertion order. An admin
records a `TieBreakDecision`, which becomes an **input** to the next computation — so
determinism survives, and a later correction that dissolves the tie makes the decision
inapplicable automatically.

**Head-to-head is scoped to the block it receives.** A mini-table is built from matches between
the tied teams only, and is rebuilt for each sub-block. If the tied teams have not all played
each other, head-to-head is skipped entirely rather than computed on partial data.

**Tie breakers advance left to right.** When a criterion splits a block, each sub-block
continues with the *next* criterion, per tournament-rules §3.

**Walkovers credit no rally points by default.** A synthetic 21-0 scoreline would let an
uncontested match dominate point-difference tie breakers. `walkoverPolicy` and
`countWalkoverPoints` are validated together so they cannot contradict each other.

**Retirements keep what was played.** Completed sets stand; the interrupted set is stored at its
score with no winner. A retired match may legitimately show a 1-1 set tally in a best-of-3.

**Byes are structural, not results.** A bye is a slot, not a walkover. Byes resolve at bracket
activation and cascade through as many rounds as needed.

**`NO_RESULT` blocks propagation.** It is the one terminal state with no winner. The bracket
refuses to guess and the stage cannot complete.

**Scoring rules are frozen per match.** `Match.scoringRules` is the snapshot taken at creation.
`computeMatchContribution` reads the rules from the match itself, so it is impossible to score a
match under rules it was not played under.

**Withdrawal does not shrink the bracket.** A withdrawn team stays in its table, cannot qualify,
and its remaining fixtures become walkovers. The next eligible team takes the qualifying place.

---

## 9. Bracket Model Notes

Two points where this implementation makes the Phase 0 design concrete.

**The champion slot.** Slot rounds run `1..log2(size) + 1`, following the documented formula
`slotCount = size / 2^(roundNumber - 1)`. The final round therefore holds exactly one slot — the
champion — which is the single slot in the main tree with `feedsIntoSlotId === null`. That is what
makes "champion = the winner of the match whose slot feeds nowhere" well defined.
`Bracket.roundCount` counts **playing** rounds and excludes the champion round.

**Bracket sections.** The optional third-place fixture lives in a `THIRD_PLACE` section rather
than in the main tree, so the invariant "exactly one terminal slot" stays true and simple to
verify regardless of whether the fixture is enabled.

---

## 10. Testing

```bash
npm test              # 537 tests
npm run test:coverage
npm run typecheck
npm run lint
npm run build
```

The whole suite runs in well under a second with no database, server, browser, Docker or
infrastructure mocks. If that stops being true, a boundary has been violated.

### Acceptance scenarios

Two full tournaments run end to end through the same harness, which reads everything from
configuration and branches on nothing:

| | Scenario A | Scenario B |
|---|---|---|
| Teams | 16 | 15 |
| Groups | 4 × 4 | 3 × 5 |
| Group matches | 24 | 30 |
| Qualification | top 2 | top 1 + best runner-up |
| Qualifiers | 8 | 4 |
| Bracket | 8 (QF, SF, F) | 4 (SF, F) |
| Scoring | best of 3, 21, win by 2, cap 30 | best of 5, 15, win by 2, no cap |

Scenario A also exercises a deliberate three-way tie, covering both the resolvable case and the
perfectly symmetric case that blocks qualification until an admin records a decision.

Two further variants prove the byes path (3 qualifiers into a bracket of 4) and the
single-elimination format, again by configuration alone.

**Scenario B is the genericity test.** If it ever needs a source change to pass, the engine is
not configuration-driven.

---

## 11. Not Implemented in V1

Deliberately out of scope, with the seams left in place:

- double elimination, Swiss, league formats (`Stage.type` is the extension point)
- `PRELIMINARY_ROUND` bracket sizing (enum value reserved; byes are used instead)
- `VOID_ALL_RESULTS` withdrawal policy (returns `UNSUPPORTED_STRATEGY` rather than guessing)
- `RANDOM` and `MANUAL` bye policies (`TOP_SEEDS` is implemented)
- team-vs-team ties, where one encounter spans several matches

Each returns an explicit `UNSUPPORTED_STRATEGY` error rather than silently doing something else.
