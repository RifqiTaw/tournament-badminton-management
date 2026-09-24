# Scoring Rules

> Status: Draft v1
> Scope: how a set is won, how a match is won, how non-standard results are scored, and how score
> validation behaves.

---

## 1. Configuration Surface

```ts
ScoringRules {
  bestOf: number              // odd: 1, 3, 5        (default example: 3)
  pointsToWin: number         // target score        (default example: 21)
  winBy: number               // margin required     (default example: 2)
  maxPoints: number | null    // hard cap            (default example: 30)

  decidingSetRules: {         // optional override for the final possible set
    pointsToWin: number
    winBy: number
    maxPoints: number | null
  } | null

  walkoverPolicy: 'CREDIT_MINIMUM_WIN' | 'CREDIT_FULL_SCORE' | 'NO_CREDIT'
  retirementPolicy: 'KEEP_PLAYED_SETS' | 'AWARD_REMAINING_SETS' | 'TREAT_AS_WALKOVER'
}
```

Derived, never stored separately:

```
setsToWin = ceil(bestOf / 2)
```

`bestOf: 3` gives `setsToWin: 2`. `bestOf: 5` gives `3`. `bestOf: 1` gives `1`.

---

## 2. Set Win Condition

A set is won by the first side to satisfy **either** clause:

```
WON(a, b) =
     (a >= pointsToWin AND a - b >= winBy)
  OR (maxPoints != null AND a = maxPoints AND a > b)
```

With the default example values (21 / 2 / 30):

| Score | Result | Why |
|---|---|---|
| 21–15 | won | reached 21 with margin 6 |
| 21–20 | **not won** | margin 1 < winBy 2 |
| 22–20 | won | margin 2 |
| 29–28 | not won | margin 1, cap not reached |
| 30–29 | won | cap reached — the `winBy` requirement is overridden by the cap |
| 30–30 | **impossible** | the cap makes the previous point match-winning; rejected as invalid |

The cap clause is what makes badminton's "golden point at 29-all" work without special-casing it in
code. Setting `maxPoints: null` yields unlimited deuce.

### 2.1 Deciding Set

If `decidingSetRules` is non-null, it replaces the base rules **only for set number `bestOf`** — the
last set that could possibly be played. This supports formats where the final set has a different
target. When null (the default), all sets use the same rules.

---

## 3. Match Win Condition

```
matchWinner = the team whose completed-set count first reaches setsToWin
```

Consequences the engine enforces:

- A match ends the instant `setsToWin` is reached. A best-of-3 match won 2–0 has **two** sets, not
  three. Creating set 3 in that situation is rejected.
- Maximum sets played = `bestOf`.
- Minimum sets played = `setsToWin`.
- A match cannot be completed with both teams below `setsToWin` unless `resultType` is
  `WALKOVER`, `RETIREMENT`, `DISQUALIFICATION`, or `NO_RESULT`.

Completing a set and completing a match are **one engine evaluation**, not two decisions. The scorer
completes a set; the engine decides whether that also ended the match.

---

## 4. Score Validation

Validation runs at two moments, with deliberately different strictness.

### 4.1 During a Live Set (permissive)

While a set is `IN_PROGRESS`:

- scores must be integers `>= 0`
- neither score may exceed `maxPoints` (when set)
- a score change of more than 1 point is allowed but flagged as a correction in `MatchEvent`
- a score that already satisfies the win condition is allowed to be *entered*, but the set must then
  be completed before any further point is recorded

This is permissive on purpose. Scorers fix typos mid-rally; the system should not fight them.

### 4.2 On Set Completion (strict)

Completing a set requires the win condition in §2 to hold exactly. Rejections:

| Submitted | Error |
|---|---|
| 21–20 | `SET_NOT_WON` — margin below `winBy` |
| 19–15 | `SET_NOT_WON` — target not reached |
| 31–29 | `SCORE_EXCEEDS_CAP` |
| 21–21 | `INVALID_SCORE` — tie cannot be a completed set |
| 30–30 | `INVALID_SCORE` — unreachable under the cap |

### 4.3 On Match Completion (strict)

- the number of completed sets must be consistent with `bestOf`
- the declared `winnerTeamId` must match the computed winner
- no set may be `IN_PROGRESS`

The engine always **computes** the winner rather than trusting the client. A submitted winner that
disagrees is a `409`, never an override.

---

## 5. Non-Standard Results

`Match.resultType` is the single field that distinguishes these. Every consumer of match data —
standings, brackets, reports — branches on it.

| resultType | Played? | Sets stored | Winner | Typical cause |
|---|---|---|---|---|
| `NORMAL` | yes | real, complete | computed | ordinary match |
| `WALKOVER` | no | none (or synthetic) | the present team | no-show, withdrawal, late arrival |
| `RETIREMENT` | partially | real, partial | opponent of retiring team | injury, illness |
| `DISQUALIFICATION` | maybe | whatever was played | opponent | misconduct, ineligibility |
| `NO_RESULT` | maybe | whatever was played | **none** | abandoned, both teams absent |

### 5.1 Walkover

No real play occurred. Storage: `resultType = WALKOVER`, `winnerTeamId` set,
`walkoverAgainstTeamId` set, and either no `MatchSet` rows or synthetic ones depending on policy.

| `walkoverPolicy` | Sets recorded | Set tally credited | Points credited |
|---|---|---|---|
| `CREDIT_MINIMUM_WIN` *(default)* | none | `setsToWin` – 0 | none |
| `CREDIT_FULL_SCORE` | synthetic (`pointsToWin` – 0, ×`setsToWin`) | `setsToWin` – 0 | full synthetic |
| `NO_CREDIT` | none | 0 – 0 | none |

The default avoids letting an uncontested match dominate point-difference tie breakers. Whichever
policy is chosen, `StandingsRules.countWalkoverPoints` must agree with it — the two are validated
together, and a contradictory pair (`CREDIT_FULL_SCORE` + `countWalkoverPoints: false`) is rejected
at configuration time rather than producing quietly confusing tables.

### 5.2 Retirement

Real play occurred, then stopped. Storage: completed sets stand; the in-progress set is stored at
its score-at-retirement with `status = COMPLETED` and `winnerTeamId = null`.

| `retirementPolicy` | Completed sets | Partial set | Set tally |
|---|---|---|---|
| `KEEP_PLAYED_SETS` *(default)* | stand | points count if `countRetirementPoints`; no set credit | as actually played |
| `AWARD_REMAINING_SETS` | stand | points count | winner topped up to `setsToWin` |
| `TREAT_AS_WALKOVER` | discarded from standings (retained in `MatchEvent`) | discarded | per walkover policy |

Worked example (best of 3, retirement at 1 set each, 11–8 in set 3):

- sets stored: `21-15` (home), `18-21` (away), `11-8` (home, no winner)
- `homeSetsWon = 1`, `awaySetsWon = 1`
- `winnerTeamId` = home (away retired)
- points for standings under `KEEP_PLAYED_SETS` with `countRetirementPoints: true`:
  home `21+18+11 = 50`, away `15+21+8 = 44`

The displayed result is `1–1 RET`, with the winner marked. This looks unusual and is correct: it is
what happened.

### 5.3 Disqualification

Treated as a retirement for scoring purposes (played sets stand) but recorded distinctly so reports
and sanctions can be tracked. Admin-only, requires a reason, always audited.

### 5.4 No Result

The only terminal state with **no winner**. Used when a match is abandoned with no attributable
cause. Its consequences:

- it counts as `played` for neither team (configurable via standings rules; V1 excludes it)
- in a knockout, `NO_RESULT` **blocks propagation** — the slot stays unresolved and an admin must
  cancel and reschedule, or declare a result. This is intentional: silently advancing nobody, or
  guessing, would be worse than a visible block.

---

## 6. Engine Interface (conceptual)

The scoring engine is a pure module. Its shape:

```ts
isSetWon(home: number, away: number, rules: SetRules): boolean
getSetWinner(set: MatchSet, rules: SetRules): TeamRef | null
validateSetScore(home: number, away: number, rules: SetRules): Result<void, ScoreError>
isMatchDecided(sets: MatchSet[], rules: ScoringRules): boolean
getMatchWinner(sets: MatchSet[], rules: ScoringRules): TeamRef | null
resolveSetRules(setNumber: number, rules: ScoringRules): SetRules   // applies decidingSetRules
computeMatchContribution(match: Match, rules: ScoringRules, standingsRules: StandingsRules): Contribution
```

`computeMatchContribution` is the bridge to standings: it turns one match — whatever its
`resultType` — into the tuple `{ played, win, loss, setsWon, setsLost, pointsFor, pointsAgainst }`
that the standings calculator sums. **All walkover and retirement policy branching lives in this one
function.** Every other consumer stays ignorant of result types, which is what keeps the standings
code simple.

No function here touches a database, a clock, or a random number generator.

---

## 7. Test Obligations

The scoring engine must ship with tests covering at minimum:

- boundary scores at `pointsToWin - 1`, `pointsToWin`, `pointsToWin + 1`
- deuce sequences up to and including `maxPoints`
- cap behaviour where `winBy` is overridden
- `maxPoints: null` (unlimited deuce)
- `bestOf: 1`, `3`, `5`
- a deciding-set override that differs from the base rules
- every `resultType`, crossed with every `walkoverPolicy` and `retirementPolicy`
- rejection of all invalid scores listed in §4.2
- property test: for random legal rule sets, `getMatchWinner` agrees with the set tally, and a match
  never contains more than `bestOf` sets
