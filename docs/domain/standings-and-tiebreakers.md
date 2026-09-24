# Standings & Tie Breakers

> Status: Draft v1
> Scope: what standings are, how they are computed, how ties are broken, and what happens when they
> cannot be.

---

## 1. Source of Truth

**Question resolved: what is the source of truth for standings?**

> **Standings are derived data. The source of truth is the set of terminal matches in the group,
> plus the configuration in force for that stage, plus any recorded tie-break decisions.**

Standings are never authored, never hand-edited, and never patched. A standings row is a pure
function:

```
standings = computeStandings(
    matches:        Match[]        // terminal matches in this group only
    memberships:    GroupMembership[]
    scoringRules:   ScoringRules   // from the stage config snapshot
    standingsRules: StandingsRules
    decisions:      TieBreakDecision[]   // recorded manual resolutions
) -> StandingsTable
```

Same inputs, same output. Always.

### 1.1 Why Derived

1. **Correction becomes trivial.** Fixing a score from three days ago is a recomputation, not a
   reconciliation exercise across a stored table.
2. **It cannot drift.** A stored, incrementally-updated table diverges from match results eventually.
   A derived one cannot.
3. **It is testable without a database.** Feed the function matches, assert the table.

### 1.2 Materialisation

Deriving on every read is wasteful when a public scoreboard is polling. So the computed table is
**cached** in a `standings_snapshot` table:

- recomputed **whenever a match in that group reaches or leaves a terminal state**
- written in the same transaction as the match change
- carries `computedAt`, `sourceRevision` (sum of contributing match revisions), and `configVersion`
- **treated as a cache, not as truth** — it can be dropped and rebuilt at any time

An admin endpoint `POST /admin/categories/:id/standings/recompute` forces a rebuild. The system
should also verify on stage completion that the snapshot matches a fresh computation, to catch bugs
before qualification is decided.

---

## 2. Computed Fields

Per team, accumulated across that group's terminal matches via `computeMatchContribution`
(see [scoring-rules.md](scoring-rules.md) §6):

| Field | Meaning |
|---|---|
| `played` | matches with a terminal, counted result |
| `wins`, `losses` | match outcomes |
| `setsWon`, `setsLost` | set tallies |
| `setDifference` | `setsWon - setsLost` |
| `pointsFor`, `pointsAgainst` | rally points across counted sets |
| `pointDifference` | `pointsFor - pointsAgainst` |
| `matchPoints` | `wins * pointsPerWin + losses * pointsPerLoss` |
| `rank` | final position after sorting and tie breaking |
| `isTied`, `tieGroupId` | set when a tie survives all tie breakers |
| `qualificationStatus` | `QUALIFIED \| ELIMINATED \| UNDECIDED \| TIE_UNRESOLVED` |
| `teamStatus` | `ACTIVE \| WITHDRAWN \| DISQUALIFIED` (display flag) |

Badminton has no draws — every counted match produces exactly one win and one loss — so
`wins + losses = played` always holds. The `matchPoints` model is retained because it makes
alternative point systems (3-for-a-win, bonus points) configuration rather than code.

---

## 3. Ranking Algorithm

**Question resolved: how are ties resolved?**

```
1. Sort all teams by primary criterion  (wins, or matchPoints if pointsPerWin != 1)
2. Partition into blocks of equal primary value
3. For each block with more than one team:
     a. Apply tieBreakers in configured order, left to right
     b. After each tie breaker, re-partition the block
     c. Stop when the block is fully ordered or tie breakers are exhausted
4. Assign dense 1-based ranks
5. Any still-tied sub-block is marked with a shared tieGroupId and isTied = true
```

Two properties matter here and are easy to get wrong:

**Tie breakers apply only within a tied block, never across the whole table.** A team that won more
matches is never overtaken on point difference.

**Each tie breaker re-partitions.** With teams A, B, C tied, if the first tie breaker separates A
from {B, C}, then the next tie breaker is applied to {B, C} *only* — and, for head-to-head, it is
recomputed using only B-vs-C matches. Applying tie breakers to the original block throughout is the
classic bug; it produces intransitive orderings.

---

## 4. Tie Breaker Catalogue

Each is a registered, named function. `StandingsRules.tieBreakers` is an ordered array of these ids.

| Id | Comparison | Notes |
|---|---|---|
| `HEAD_TO_HEAD` | mini-table among the tied teams only | see §5 |
| `WINS` | more wins | usually the primary, available as a tie breaker too |
| `MATCH_POINTS` | more match points | for non-unit point systems |
| `SET_DIFFERENCE` | higher `setsWon - setsLost` | |
| `SETS_WON` | higher `setsWon` | |
| `SET_RATIO` | higher `setsWon / setsLost` | handles unequal match counts; `setsLost = 0` ranks highest |
| `POINT_DIFFERENCE` | higher `pointsFor - pointsAgainst` | |
| `POINTS_FOR` | higher `pointsFor` | |
| `POINT_RATIO` | higher `pointsFor / pointsAgainst` | |
| `HEAD_TO_HEAD_SET_DIFF` | set difference within the tied subset | |
| `HEAD_TO_HEAD_POINT_DIFF` | point difference within the tied subset | |
| `FEWEST_WALKOVERS_AGAINST` | fewer forfeits given | rewards teams that actually played |
| `SEED` | better (lower) seed number | deterministic, unseeded ranks last |
| `RANDOM_SEEDED` | seeded RNG draw | **deterministic** via `Tournament.drawSeed` |

**Default example order:** `HEAD_TO_HEAD` → `SET_DIFFERENCE` → `POINT_DIFFERENCE` → `POINTS_FOR`.

A tie breaker never throws. It returns "cannot distinguish" and the chain moves on.

---

## 5. Head-to-Head

`HEAD_TO_HEAD` is the subtle one and needs an explicit specification.

**Two teams tied** — compare the result of the match(es) between them. With
`matchesPerOpponent > 1`, compare wins between them first, then set difference in those matches,
then point difference in those matches.

**Three or more teams tied** — build a **mini-table** containing only matches played *between the
tied teams*, then rank within it by: wins, then set difference, then point difference.

A cycle on wins does **not** by itself make the mini-table unresolvable — the mini-table has its
own three criteria, and a cycle simply means the first of them is exhausted:

```
A, B, C tied on 2 wins each in a 4-team group.
Matches among them:  A beat B,  B beat C,  C beat A   (a cycle)

Mini-table wins:      A 1-1,  B 1-1,  C 1-1     -> level, try set difference
Mini-table set diff:  A +1,   B  0,   C -1      -> RESOLVED as A, B, C
```

`HEAD_TO_HEAD` reports "cannot distinguish", and the chain moves on to the next configured tie
breaker, only when the mini-table is level on **wins, set difference and point difference**:

```
Mini-table wins:      A 1-1,  B 1-1,  C 1-1     -> level
Mini-table set diff:  A  0,   B  0,   C  0      -> level
Mini-table point diff:A  0,   B  0,   C  0      -> level
-> cannot distinguish; proceed to SET_DIFFERENCE over all group matches
```

**Rules the implementation must follow:**

1. If the tied teams have not all played each other (e.g. withdrawals), head-to-head is
   **skipped entirely** and the chain moves to the next tie breaker. A partial mini-table is not a
   fair comparison.
2. If applying head-to-head separates the block into sub-blocks, the mini-table is **recomputed**
   for each sub-block using only that sub-block's matches.
3. Walkovers count in head-to-head as wins, but their points are included only if
   `countWalkoverPoints = true` — consistent with the main table.
4. Circular results are an expected, normal outcome, not an error — and, per the worked example
   above, usually still resolvable on the mini-table's set or point difference.

---

## 6. Unresolvable Ties

**Question resolved: what happens when a tie cannot be automatically resolved?**

If the whole chain is exhausted and teams remain tied, the engine does **not** pick arbitrarily and
does **not** fall back to insertion order, team id, or alphabetical name. Those produce answers that
look authoritative while being meaningless.

Instead:

1. Tied teams are marked `isTied = true` with a shared `tieGroupId`.
2. They receive the **same** `rank` (dense ranking: 1, 2, 2, 4).
3. If the tie spans the qualification cut-off, the affected teams get
   `qualificationStatus = TIE_UNRESOLVED`.
4. **The category cannot advance to the knockout stage.** The `GROUP_STAGE -> KNOCKOUT_STAGE`
   transition guard fails with `UNRESOLVED_TIE_BLOCKS_QUALIFICATION`, listing the teams.
5. The admin UI surfaces this prominently with the tied teams and all their comparative statistics.

### 6.1 Manual Resolution

The admin resolves it explicitly, typically after a drawing of lots at the venue:

```
POST /api/v1/admin/groups/:groupId/tie-break
{
  "tieGroupId": "...",
  "orderedTeamIds": ["team-c", "team-a", "team-b"],
  "method": "DRAWN_LOT",          // DRAWN_LOT | COMMITTEE_DECISION | PLAYOFF_RESULT
  "reason": "Lots drawn 2026-09-20 14:30, witnessed by referee A. Rahman"
}
```

This writes a `TieBreakDecision` row and an `AuditLogEntry`.

**The decision becomes an input to the engine, not an override of its output.** `computeStandings`
takes `decisions[]` as a parameter and applies any matching decision as the final tie breaker.
Recomputation therefore reproduces the resolved table exactly — determinism is preserved, and a
later score correction that *dissolves* the tie makes the decision inapplicable and it is ignored
(while remaining in the audit trail).

### 6.2 Note on `RANDOM_SEEDED`

A tournament that wants automatic resolution can append `RANDOM_SEEDED` to its tie breaker chain.
Because it draws from the tournament's seeded PRNG, the result is reproducible and auditable — it is
a recorded lot draw, not an arbitrary sort. It is **not** in the default chain: an organiser should
choose that, not inherit it.

### 6.3 Ties That Do Not Block

A tie entirely above or entirely below the qualification cut-off is **cosmetic**. Two teams tied for
3rd and 4th in a group where the top 2 advance does not block anything. The engine only blocks when
`rank == topNPerGroup` and `rank == topNPerGroup + 1` fall inside the same `tieGroupId`.

---

## 7. Cross-Group Comparison

Needed for "best third-placed teams" when qualifiers must fill a bracket.

The problem: groups may have different sizes (see [tournament-rules.md](tournament-rules.md) §5.1),
so raw totals are not comparable — a team in a 5-team group plays more matches than one in a 4-team
group.

**V1 rules:**

1. If all groups are equal in size, compare raw totals using `bestThirdComparison`.
2. If group sizes differ **and** `qualification.normaliseAcrossUnequalGroups` is true (the
   default), **normalise to per-match averages** before comparing: `wins / played`,
   `setDifference / played`, `pointDifference / played`. Setting the flag to false compares raw
   totals, which favours teams from larger groups.
3. Excluding each team's results against the lowest-ranked team in its group, to equalise match
   counts before comparing, is the approach large tournaments use. It is **not implemented in V1**
   and there is no configuration flag for it; per-match averaging is the only normalisation the
   engine performs.
4. `HEAD_TO_HEAD` is **never valid** across groups and is silently skipped if configured there.

### 7.1 Selection ties block; ordering ties do not

Not every unresolvable cross-group tie is equally serious, and the engine distinguishes two cases.

**A tie that decides *who qualifies* blocks.** If the teams either side of the best-third cut-off
cannot be separated on the configured metrics, `resolveQualifiers` refuses with
`UNRESOLVED_TIE_BLOCKS_QUALIFICATION` and lists the tied teams. This follows the same path as §6:
the engine will not pick, and an admin records a decision.

**A tie that only decides *seed order* does not block.** Two group winners with identical records
are both going to the bracket regardless; the only open question is which of them is seed 1. The
engine settles this by **group display order** — deterministic, explainable, and stable across
recomputation — and attaches a warning to the result:

```
{ code: 'SEED_ORDER_TIE',
  message: 'Teams at rank 1 could not be separated on the configured metrics;
            seed order falls back to group order',
  details: { rank: 1, teamIds: ['A1', 'B1'] } }
```

This is a deliberate asymmetry. Blocking a whole category because two group winners happen to have
matching records would be disproportionate: nothing about the qualifier *set* is ambiguous, only
the order within it. The warning exists so the fallback is visible to an organiser rather than
silent, and an admin who cares can still impose an order with a recorded decision.

Falling back to group order is not "inventing a ranking" in the §6 sense — it orders teams whose
qualification is already settled, and it never changes which teams advance.

---

## 8. Worked Example

Default example configuration. Group A, 4 teams, single round robin, best of 3 to 21.

| Match | Result |
|---|---|
| T1 v T2 | 21-15, 21-18 (T1 wins 2-0) |
| T3 v T4 | 21-19, 19-21, 21-17 (T3 wins 2-1) |
| T1 v T3 | 18-21, 21-16, 19-21 (T3 wins 2-1) |
| T2 v T4 | 21-12, 21-14 (T2 wins 2-0) |
| T1 v T4 | 21-10, 21-13 (T1 wins 2-0) |
| T2 v T3 | 21-19, 21-23, 21-19 (T2 wins 2-1) |

Accumulated over all six matches, that gives:

| Team | P | W | L | SW | SL | SD | PF | PA | PD |
|---|---|---|---|---|---|---|---|---|---|
| T1 | 3 | 2 | 1 | 5 | 2 | +3 | 142 | 114 | +28 |
| T2 | 3 | 2 | 1 | 4 | 3 | +1 | 138 | 129 | +9 |
| T3 | 3 | 2 | 1 | 5 | 4 | +1 | 180 | 178 | +2 |
| T4 | 3 | 0 | 3 | 1 | 6 | -5 | 106 | 145 | -39 |

T1, T2 and T3 are tied on 2 wins, so the block `{T1, T2, T3}` goes to the configured chain
`HEAD_TO_HEAD -> SET_DIFFERENCE -> POINT_DIFFERENCE -> POINTS_FOR`.

**Step 1 — `HEAD_TO_HEAD`.** Build the mini-table from the three matches played *between* these
teams only (T1 v T2, T1 v T3, T2 v T3):

| Team | W | L | SW | SL | SD | PF | PA | PD |
|---|---|---|---|---|---|---|---|---|
| T1 | 1 | 1 | 3 | 2 | **+1** | 100 | 91 | +9 |
| T3 | 1 | 1 | 3 | 3 | **0** | 119 | 121 | -2 |
| T2 | 1 | 1 | 2 | 3 | **-1** | 96 | 103 | -7 |

Every team is 1-1 on wins, so the mini-table falls through to its second criterion, set difference
— and there the three separate cleanly: T1 (+1), T3 (0), T2 (-1).

**The block is fully resolved at step 1.** The chain stops; `SET_DIFFERENCE` and
`POINT_DIFFERENCE` over the whole group are never consulted.

Final: 1st T1, 2nd T3, 3rd T2, 4th T4. With `topNPerGroup: 2`, **T1 and T3 qualify** — T1 as A1,
T3 as A2.

### 8.1 The same data with a different chain

Tie breaker order is significant, and this example shows why. Configure
`SET_DIFFERENCE -> POINT_DIFFERENCE` with no head-to-head, and the same six matches produce a
*different, equally correct* table:

1. **`SET_DIFFERENCE`** over all group matches — T1 +3, T2 +1, T3 +1. This separates T1, leaving
   the sub-block `{T2, T3}`.
2. **`POINT_DIFFERENCE`** applied to `{T2, T3}` alone — T2 +9, T3 +2. Resolved.

Final: 1st T1, 2nd T2, 3rd T3, 4th T4 — so **T1 and T2 qualify** instead.

Note the re-partitioning in step 2: point difference is applied only to the teams still tied after
step 1, never to the original block.

### 8.2 When the chain runs out

If the mini-table had been level on wins, set difference *and* point difference, `HEAD_TO_HEAD`
would have reported "cannot distinguish" and the chain would have moved on to `SET_DIFFERENCE`,
then `POINT_DIFFERENCE`, then `POINTS_FOR`. Only if every configured criterion is exhausted does
the group become `TIE_UNRESOLVED` — at which point qualification blocks and an admin records a
decision (§6.1). A circular 1-1-1 record is **not** on its own enough to make a tie unresolvable.

---

## 9. Engine Interface (conceptual)

```ts
computeStandings(input: StandingsInput): StandingsTable
computeMiniTable(teams: TeamRef[], matches: Match[], rules): StandingsTable
applyTieBreakers(block: StandingsRow[], breakers: TieBreakerId[], ctx): StandingsRow[][]
resolveQualifiers(tables: StandingsTable[], rules: QualificationRules): QualificationResult
```

`QualificationResult` carries either an ordered, seeded qualifier list or a structured
`blocked: { reason, tiedTeams }`. It never returns a partially-valid list — the caller cannot
accidentally build a bracket from an ambiguous result.

---

## 10. Test Obligations

- an undisputed table (no ties)
- two-way, three-way, and four-way ties
- circular head-to-head
- head-to-head skipped because the tied teams did not all play each other
- each tie breaker in isolation
- tie breaker ordering: the same data with different configured orders yields different, correct ranks
- ties that block qualification vs ties that do not
- a `TieBreakDecision` applied, and recomputation reproducing it
- a `TieBreakDecision` that no longer applies after a score correction
- groups containing withdrawn teams and walkovers, under both `countWalkoverPoints` settings
- cross-group best-third comparison with equal and with unequal group sizes
- property test: ranks are always a valid dense sequence; no team is ranked above another with
  strictly more wins
