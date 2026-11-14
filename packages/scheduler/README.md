# @tournament/scheduler

A pure, deterministic validator and solver for schedules: things that use exclusive resources over time,
with participants and ordering dependencies. Zero runtime dependencies, no I/O, no ambient time,
and no knowledge of tournaments — a badminton court, a futsal pitch and an exam room are all just
resources. Lint rules forbid importing any other workspace package.

The tournament application adapts to it in `apps/api/src/application/tournament-schedule.ts`.

## Model

| Concept | Type | Notes |
|---|---|---|
| Resource | `SchedulingResource` | `available` (default `true`), `exclusive` (default `true`), `unavailableIntervals` (closures) |
| Item | `ScheduledItem` | `resourceId?`, `interval?`, `participantIds?`, `hasUnresolvedParticipants?`, `locked?` |
| Interval | `TimeInterval` | half-open `[start, end)`: back-to-back items do not overlap |
| Instant | `Instant` | ISO-8601 with an explicit `Z` or `±hh:mm`; text without an offset is rejected, never read in the host timezone |
| Dependency | `SchedulingDependency` | `predecessorId → successorId`, `carriesParticipants?`, `minimumGapMinutes?` |
| Constraints | `SchedulingConstraints` | `minimumRestMinutes` (default 0), `resourceChangeoverMinutes` (default 0), `planningWindows` (absent: no window rule; `[]`: nothing may be scheduled) |

## API

```ts
validateSchedule(input): ScheduleValidationResult
validateScheduleChange({ ...input, baseline }): ScheduleValidationResult
parseInstant(text): number | null // epoch ms, strict
```

`validateSchedule` checks a whole schedule. `validateScheduleChange` compares a proposal with the
schedule as it stands and reports only what the change is responsible for:

- a locked item whose resource or interval changes (or that disappears) → `LOCKED_ITEM_CHANGED`
- constraint violations only when they involve a changed item
- unknown/unavailable resources only for an item whose resource itself changed
- input problems with the whole input always

The result is `{ valid, violations, warnings, participantCoverage, unresolvedItemIds }`.
`valid` means no `ERROR` violations. Violations are sorted by a fixed code order, then item ids,
so the same input in any order gives the same result. Each violation carries typed fields
(`itemIds`, `resourceId`, `participantIds`, `predecessorId`/`successorId`,
`requiredGapMinutes`/`actualGapMinutes`, `value`) plus an English developer message; applications
render their own user-facing text from the fields.

## Rules

| Code | Severity | Rule |
|---|---|---|
| `INVALID_IDENTIFIER`, `DUPLICATE_ITEM_ID`, `DUPLICATE_RESOURCE_ID` | error | ids must be non-empty and unique; duplicated items are left out of every check |
| `INVALID_TIMESTAMP`, `NON_POSITIVE_DURATION` | error | strict instants; `end > start` |
| `INVALID_CONSTRAINT` | error | rest and gaps are finite and ≥ 0 (never silently ignored) |
| `UNKNOWN_DEPENDENCY_ITEM`, `DEPENDENCY_CYCLE` | error | dependencies name known items and form no cycle (detected in linear time, no recursion) |
| `UNKNOWN_RESOURCE`, `RESOURCE_UNAVAILABLE` | error | an assignment names a known, available resource |
| `LOCKED_ITEM_CHANGED` | error | change validation only |
| `OUTSIDE_PLANNING_WINDOW` | error | with planning windows, every scheduled item lies entirely inside one |
| `RESOURCE_UNAVAILABLE_WINDOW` | error | no item overlaps one of its resource's unavailable intervals (touching is fine) |
| `RESOURCE_OVERLAP` | error | one item at a time on an exclusive resource |
| `RESOURCE_CHANGEOVER` | error | at least `resourceChangeoverMinutes` between two items on one exclusive resource |
| `PARTICIPANT_OVERLAP` | error | one item at a time per participant; one violation per pair of items, naming every shared participant |
| `PARTICIPANT_REST` | error | at least `minimumRestMinutes` between a participant's items (symmetric) |
| `DEPENDENCY_NOT_SCHEDULED` | error | a timed successor needs a timed predecessor |
| `DEPENDENCY_ORDER` | error | successor starts ≥ predecessor end + gap; the rest is added when the dependency carries participants |
| `POTENTIAL_PARTICIPANT_CONFLICT` | warning | an item with unresolved participants: someone who could advance into it is booked elsewhere at an overlapping or too-close time |

## Limitations

- Participant safety for items with unresolved participants is advisory only
  (`participantCoverage: 'PARTIAL'`). Once participants are known, the caller must validate again.
- Advisories look one level deep at the other item: only its known participants are compared.
- Pairwise checks are quadratic per resource and per participant in the worst case — fine for
  hundreds of items, not designed for tens of thousands.
- The solver (below) is heuristic: it never claims optimality, and a `HEURISTIC` reason for an
  unscheduled item is not a proof that the item cannot be placed.

## Solver (Phase S3)

```ts
generateSchedule(input: SolverInput, options?: SolverOptions): SolverResult
```

`SolverInput` is a validator input plus planning data. Each `SolverItem` has:
- `durationMinutes`
- optional `eligibleResourceIds`
- its current `assignment` (resource, start, optional end)
- `locked`
- `earliestStart`
- `dueAt` (soft)
- `priority`
- `sequence`

A `horizon` bounds new placements. It is required when there are no planning windows (the solver never invents working hours), and intersected with them when there are.

`SolverOptions`:

| Option | Default | Notes |
|---|---|---|
| `seed` | 1 | uint32 |
| `granularityMinutes` | 5 | starts are epoch-aligned multiples |
| `keepExistingAssignments` | `false` | `false`: unlocked bookings are replanned |
| `provisionalParticipants` | `AVOID` | or `IGNORE` |
| `weights` | see Objective | |
| `budget` | `maxIterations` 1500, `maxEvaluations` 150 000 | |

`SolverResult`:

| Field | Contents |
|---|---|
| `status` | `COMPLETE` / `PARTIAL` / `INVALID_INPUT` |
| `optimality` | always `'NOT_PROVEN'` |
| `valid` | the validator's verdict on the final plan |
| `assignments` | each `FIXED` or `PLACED`, with `changed` |
| `unscheduled` | with reasons |
| `violations`, `warnings`, `participantCoverage` | the validator's verdict on the final plan |
| `baselineViolations` | conflicts already in the existing bookings |
| `inputIssues` | problems with the input |
| `quality` | greedy and final metrics |
| `diagnostics.capacity` | demand against supply (see Unscheduled reasons) |
| `statistics` | evaluations, iterations, moves |
| `seed`, `solver` | `greedy-local-search` `1.0.0` |
| `inputFingerprint` | FNV-1a 64 over the normalised input |

### Determinism

The same input, options and solver version give a deep-equal result on any machine and in any timezone (tested with fast-check). This holds because:
- the input is normalised and sorted by id before anything else, so input order cannot matter;
- the only randomness is a seeded mulberry32 generator;
- budgets count evaluations, not time;
- instants are parsed and formatted without `Date`.

### Hard constraints

Every placement goes through one feasibility search. Each constraint becomes a set of forbidden start times, as open intervals `(lo, hi)`, for the item being placed (duration `d`):

| Constraint | Forbidden starts |
|---|---|
| booking `[s, e)` on the same exclusive resource, changeover `c` | `(s − d − c, e + c)` |
| booking `[s, e)` of a shared participant, rest `r` | `(s − d − r, e + r)` |
| unavailable time `[s, e)` of the resource | `(s − d, e)` |
| planning window `[w0, w1)` ∩ horizon | starts outside `[w0, w1 − d]` |
| predecessor ending at `e` with gap `g` | starts before `e + g` |
| placed successor starting at `s` with gap `g` | starts after `s − g − d` |
| `earliestStart` | starts before it |

The feasible starts are the windows minus the merged forbidden intervals, found in one sweep:
- **Cost:** `O(k log k)` for `k` relevant bookings.
- **No minute scanning:** the sweep jumps from boundary to boundary.
- **Termination:** guaranteed, because each jump strictly increases the candidate start.

Fixed items:
- Locked items are never moved.
- With `keepExistingAssignments`, every booked item is fixed too.
- A locked item without a booking stays unassigned.

Eligibility, availability and durations are respected by construction. No constraint is ever relaxed to place more items.

The validator is the final authority. On the final plan it runs `validateScheduleChange` (against the existing bookings) plus the solver-only rules: eligibility, horizon and release times. Any placement it refuses is withdrawn. That is never expected: `statistics.rejectedByValidation` counts it, and the property tests assert it stays 0.

### Construction (greedy)

1. **Order:** Kahn's topological order over the placeable items. A successor is placed only after all its predecessors are.
2. **Among ready items:** higher `priority` first, then lower `sequence`, then the longer remaining dependency chain (critical path in minutes), then id.
3. **Placement:** each item takes its earliest feasible start over all eligible resources.
4. **Ties:** the tightest fit (least idle left before it), then the least-booked resource, then the resource id.

Complexity: `O(n · R · k log k)`.

### Local search

Seeded moves on a copy of the plan, each re-placing items through the same feasibility search:

| Move | Share | What it does |
|---|---|---|
| `RELOCATE` | 35 % | moves one item to the best of up to 6 sampled feasible slots: the earliest and latest start of each free region, on every eligible resource |
| `SWAP` | 20 % | two items exchange resource and start, if both fit |
| `CHAIN_SHIFT` | 15 % | moves an item to another feasible slot and re-places all its placed descendants at their earliest |
| `RUIN_RECREATE` | 30 % | removes 2–7 items close in time and re-inserts them, with every unscheduled item, in construction order (taking the runner-up slot 25 % of the time) |

Rules of the search:
- After a move, any item whose predecessor became unplaced is unplaced too.
- **Acceptance:** a move is accepted when it is no worse in (unscheduled items, soft cost), so plateaus are crossed.
- **Best plan:** the best plan seen is kept, compared by (unscheduled, soft cost, sum of starts), so earlier wins ties.
- **No improvement:** the greedy plan itself is returned.
- **Budgets:** `maxIterations` and `maxEvaluations`.

### Objective

The comparison is lexicographic:
1. Fewer unscheduled items first, so no soft gain can buy an unplaced item.
2. Then a weighted sum of soft metrics.

All metrics are in minutes, except changed assignments (per item). A weight is the cost of one unit:

| Metric | Meaning | Default weight |
|---|---|---|
| `makespanMinutes` | planning-window minutes elapsed until the last booking ends (nights and breaks excluded) | 10 |
| `resourceIdleMinutes` | per exclusive resource and window it is used in: time from the window (or horizon) start to its first booking, plus gaps beyond the changeover | 1 |
| `participantWaitMinutes` | per known participant: gaps between consecutive items in one window beyond the minimum rest | 1 |
| `utilizationImbalanceMinutes` | population standard deviation of booked minutes per available resource | 1 |
| `latenessMinutes` | minutes past each item's `dueAt` | 5 |
| `changedAssignments` | items whose booking differs from the existing one (stability) | 0 |

How the weights steer the plan:
- **Higher `makespan`:** finishes earlier, at the cost of longer waits.
- **Higher `participantWait`:** groups each participant's items closer together (never below the minimum rest), possibly finishing later.
- **`changedAssignments` above 0:** keeps a replan close to the existing schedule.

### Unscheduled reasons

| Code | Certainty | Meaning |
|---|---|---|
| `INVALID_DURATION`, `LOCKED_UNASSIGNED`, `DEPENDENCY_CYCLE` | proven | the item may not be placed at all |
| `NO_ELIGIBLE_RESOURCE`, `NO_PLANNING_WINDOW`, `DURATION_EXCEEDS_WINDOWS` | proven | no resource / no time / no window long enough |
| `RESOURCE_UNAVAILABLE` | proven | closures leave no free span long enough on any eligible resource |
| `DEPENDENCY_WINDOW` | proven / heuristic | fixed (proven) or placed (heuristic) predecessors and successors leave no time |
| `LOCKED_BOOKING_CONFLICT` | proven | fixed bookings alone leave no feasible time |
| `DEPENDENCY_UNSCHEDULED` | proven if the predecessor is itself unplaceable, else heuristic | a predecessor is not placed |
| `RESOURCE_CAPACITY`, `PARTICIPANT_CONFLICT`, `MINIMUM_REST_CONFLICT`, `CHANGEOVER_CONFLICT` | heuristic | relaxing this one constraint against the plan found would make room |
| `SEARCH_EXHAUSTED` | heuristic | several constraints combine; another plan might still fit it |
| `VALIDATION_REJECTED` | heuristic | the final validation refused the placement (defect guard) |

"Proven" is relative to the search space: starts on the configured granularity.

Separately, `diagnostics.capacity` compares two totals inside the windows (closures removed):
- **Demand:** `Σ(d + c)` of the work.
- **Supply:** `Σ(free segment + c)` of resource time.

Demand above supply proves that no schedule places every item, without saying which.

### Benchmarks

Run with `npm run bench --workspace @tournament/scheduler`.

The workloads are generic and tournament-shaped (`tests/workloads.ts`):
- four-team groups plus an eight-team knockout per category;
- players in pairs, with a third of them in two categories;
- sessions 08–12 and 13–18 at +07:00;
- 30-minute items, rest 20, changeover 5;
- the default budget, best of 3 runs.

Measured on an AMD Ryzen 7 4800H, Node 22.22, Windows 11:

| Workload | Total | Greedy | Validation | Evaluations | Placed (greedy→final) | Soft cost vs greedy | Wait (min) | Idle (min) | Makespan (min) |
|---|---|---|---|---|---|---|---|---|---|
| 16 / 2 courts, 1 day | 120 ms | 2 ms | 0.3 ms | 6 016 | 16→16 | −20.3 % | 1150→320 | 135→105 | 370→355 |
| 64 / 4 courts, 2 days | 350 ms | 9 ms | 0.7 ms | 12 304 | 64→64 | −30.1 % | 3910→840 | 675→350 | 770→740 |
| 64 / 4 courts, 1 day (over capacity) | 341 ms | 9 ms | 0.4 ms | 55 576 | 48→54 of 64 | n/a (more placed) | 3910→2195 | 425→230 | 540→540 |
| 128 / 6 courts, 2 days | 635 ms | 11 ms | 1.1 ms | 18 080 | 128→128 | −28.5 % | 6325→1840 | 945→635 | 960→960 |
| 256 / 8 courts, 3 days | 1 332 ms | 27 ms | 1.5 ms | 24 076 | 256→256 | −22.0 % | 6745→1685 | 925→910 | 1295→1350 |

The 128-match target (under 2 s) is met with room to spare.

With the default weights, the 256-match plan trades 55 minutes of makespan for 5 060 fewer waiting minutes. A higher `makespan` weight reverses that trade.

The run is synchronous: it blocks a Node.js event loop for its duration, bounded by the budget (see the API's caps).
