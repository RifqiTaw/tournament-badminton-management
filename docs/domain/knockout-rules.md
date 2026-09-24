# Knockout Rules

> Status: Draft v1
> Scope: how the bracket is sized and built, how participants are assigned and seeded, how byes
> work, and how winners propagate.

---

## 1. Bracket Model

A bracket is a **static tree of slots, wired at creation time**. It is not recomputed from results
on each read.

```
Bracket (size = 8, roundCount = 3)

Round 1 (Quarter Final)     Round 2 (Semi Final)     Round 3 (Final)
  slot 1  --+
            +--> slot 1 --+
  slot 2  --+             |
                          +--> slot 1  --> CHAMPION
  slot 3  --+             |
            +--> slot 2 --+
  slot 4  --+
```

Every slot carries `feedsIntoSlotId`. Propagation is therefore a single field write following one
link, not a re-derivation of pairings. This is the core design decision of the knockout engine: it
makes propagation trivially correct and trivially testable.

**Round numbering** counts from the first round played (`roundNumber = 1`), not from the final.
Round names are derived from the number of teams entering the round:

| Teams entering | Derived name |
|---|---|
| 2 | Final |
| 4 | Semi Final |
| 8 | Quarter Final |
| 16 | Round of 16 |
| 32 | Round of 32 |

Names are overridable per round.

---

## 2. Bracket Sizing

**Question resolved: what happens if knockout size is not a power of two?**

A single-elimination tree is only well-formed at a power of two. With `Q` qualifiers:

```
bracketSize = 2 ^ ceil(log2(Q))
byeCount    = bracketSize - Q
```

| Qualifiers | Bracket size | Byes |
|---|---|---|
| 8 | 8 | 0 |
| 6 | 8 | 2 |
| 12 | 16 | 4 |
| 5 | 8 | 3 |
| 2 | 2 | 0 |

**V1 policy: `NEXT_POWER_OF_TWO` with byes.** Byes are awarded to the **highest seeds**
(`byePolicy: TOP_SEEDS`), so the strongest qualifiers skip the first round. This is the standard
approach, it is simple, and it needs no extra round of scheduling.

A bye is a real `BracketSlot` with `isBye = true` and `teamId = null`. Its paired slot's occupant
advances automatically the moment the bracket is activated — no match is created, and nothing is
recorded as a walkover, because no opponent ever existed. (This distinction matters: a bye is a
structural artefact; a walkover is a match result.)

### 2.1 Rejected Alternative — Preliminary Round

The alternative is a preliminary round where `2 * (Q - bracketSize/2)` low seeds play into the main
draw. It is fairer (nobody skips a round) but costs an extra round, extra scheduling, and a second
bracket shape. `bracketSizePolicy` reserves the enum value `PRELIMINARY_ROUND` as an extension point;
**V1 does not implement it**.

### 2.2 Edge Cases

| Case | Behaviour |
|---|---|
| `Q < 2` | activation refused — `INSUFFICIENT_QUALIFIERS` |
| `Q = 2` | bracket of size 2: a single Final |
| `Q` is a power of two | no byes |
| Byes exceed half the bracket (`Q < bracketSize/2`) | impossible by construction — flagged as an internal error if ever seen |
| A qualifier withdraws before the bracket activates | it is dropped and `Q` is recomputed before sizing |
| A qualifier withdraws after activation | its slot stays; its opponent wins by walkover |

---

## 3. Participant Assignment

**Question resolved: how are knockout participants assigned?**

### 3.1 From a Group Stage

After the group stage completes and qualification is unblocked, `resolveQualifiers` produces an
ordered list. Each qualifier carries `{ teamId, groupId, groupRank }`.

The list is ordered by `groupRank` first, then by cross-group strength within the same rank — so all
group winners precede all runners-up:

```
A1, B1, C1, D1, A2, B2, C2, D2
```

Seed numbers are assigned in that order: A1 = seed 1 … D2 = seed 8. Within the same `groupRank`,
ordering uses `bestThirdComparison` metrics so that the strongest group winner gets seed 1.

### 3.2 From Direct Entry (SINGLE_ELIMINATION)

Participants are the confirmed, active teams. Seeds come from `Team.seed` where present; unseeded
teams are ordered by the tournament's seeded PRNG.

### 3.3 Seeding Strategies

| Strategy | Behaviour |
|---|---|
| `CROSS_GROUP` *(default for GROUP_KNOCKOUT)* | Group winners meet runners-up from a different group; teams from the same group cannot meet before the final possible round |
| `STANDARD_SEEDED` *(default for SINGLE_ELIMINATION)* | Classic 1-vs-N bracket seeding |
| `RANDOM` | Seeded PRNG shuffle, then standard placement |
| `MANUAL` | Admin assigns every slot; engine validates only structural legality |

### 3.4 Standard Seeded Placement

Slot positions are generated recursively so that seed 1 and seed 2 can only meet in the final:

```
size 2:   [1, 2]
size 4:   [1, 4, 3, 2]
size 8:   [1, 8, 5, 4, 3, 6, 7, 2]
size 16:  [1, 16, 9, 8, 5, 12, 13, 4, 3, 14, 11, 6, 7, 10, 15, 2]
```

Construction rule: given the ordering for size `n`, the ordering for `2n` replaces each seed `s`
with the pair `(s, 2n + 1 - s)`. This guarantees seed `k` and seed `k+1` are placed in opposite
halves at every level.

### 3.5 Cross-Group Placement

With the default example (4 groups, top 2, bracket of 8), the pairing rule is: a group winner faces
a runner-up from a **different** group.

```
Quarter Final 1:  A1  v  B2
Quarter Final 2:  C1  v  D2
Quarter Final 3:  B1  v  A2
Quarter Final 4:  D1  v  C2
```

Halves are arranged so that A1 and B1 (the two strongest winners by seed) are in opposite halves.

**Constraint the generator must satisfy:** no two teams from the same group meet before the semi
final, unless the bracket is too small for that to be possible (e.g. 2 groups into a bracket of 4),
in which case the constraint is relaxed and a warning is attached to the generated bracket.

#### Regular shape

The pairing rule above is implemented by **pairing up the groups** — A with B, C with D, and so on
in group order — and swapping their runners-up, which is what produces `A1 v B2` / `B1 v A2`. It
applies when the qualifier set is *regular*:

- exactly two ranks qualify (rank 1 and rank 2), and
- every group contributes both, and
- no qualifier arrived as a best-third, and
- the qualifier count exactly fills the bracket (no byes)

The default example satisfies all four, and the result is the documented pairing: no two teams from
the same group can meet before the **final**.

#### Irregular shape — documented fallback

Any other qualifier set — best-thirds included, groups contributing unequal numbers, a qualifier
count that needs byes, or more than two ranks advancing — has no well-defined group-pairing, because
there is no longer a clean "one winner and one runner-up per group" structure to pair.

In that case the engine falls back to **`STANDARD_SEEDED` placement followed by a deterministic
same-group repair pass**:

1. Place the qualifiers in the standard seeded order (knockout-rules §3.4).
2. Scan the first-round pairings in order. Where both sides come from the same group, find the
   first later pairing whose swap resolves the clash without creating a new one, and swap.
3. Attach a warning to the placement result recording that the fallback was used.

This is deterministic and reproducible, and it satisfies the weaker but still meaningful guarantee
that **no two teams from the same group meet in round one**. It does *not* promise separation all
the way to the final — with best-thirds in the draw, that is not always achievable at all.

The fallback is a documented behaviour, not a defect. A stronger general-purpose cross-group
algorithm is a candidate for a later version; V1 prefers a rule that is simple to explain to an
organiser over one that is optimal but opaque.

### 3.6 Bye Placement

Byes are assigned to the top `byeCount` seeds under `TOP_SEEDS`. With 6 qualifiers in a bracket of 8:

```
QF1:  seed 1   v  BYE        -> seed 1 advances automatically
QF2:  seed 4   v  seed 5
QF3:  seed 3   v  seed 6
QF4:  seed 2   v  BYE        -> seed 2 advances automatically
```

---

## 4. Winner Propagation

**Question resolved: how are knockout winners propagated?**

### 4.1 Algorithm

When a knockout match reaches a terminal state:

```
1. Determine winnerTeamId (or null for NO_RESULT)
2. Find the match's slot -> read feedsIntoSlotId
3. Write winnerTeamId into the target slot
4. If the target slot's sibling is also filled:
      - ensure the target round's match exists with both teams set
      - transition that match SCHEDULED -> READY
5. Emit bracket.updated
6. If the completed match was the final, resolve the champion and complete the stage
```

All of this happens inside the **same transaction** that completed the match. There is no background
job, no eventual consistency, and no window in which the bracket disagrees with its results.

### 4.2 Propagation Is Derived

Slot occupancy is materialised for query speed but classified as **derived**: it must be
reconstructible by replaying terminal matches in round order. A `recomputeBracket` admin operation
does exactly that, and stage completion verifies materialised state against a fresh replay.

### 4.3 Bye Propagation

Byes propagate at **bracket activation**, before any match is played. Activation walks round 1,
advances every non-bye occupant paired with a bye, and cascades — because a team advancing into
round 2 may complete a round-2 pairing immediately. The cascade is bounded by `roundCount`.

### 4.4 Walkover, Retirement, Disqualification

All three produce a `winnerTeamId` and propagate **identically to a normal win**. The bracket does
not care *how* a match was won. This is the payoff of putting all result-type branching inside
`computeMatchContribution` (see [scoring-rules.md](scoring-rules.md) §6).

### 4.5 NO_RESULT

`NO_RESULT` yields no winner and **blocks propagation**. The downstream slot stays empty, its match
stays `SCHEDULED`, and the stage cannot complete. An admin must either correct the match to a real
result or cancel and replace it. The system deliberately refuses to guess.

### 4.6 Correction After Propagation

If an admin corrects a completed knockout match and the winner changes:

- if the downstream match has **not** started: the slot is rewritten and the downstream match is
  updated in place
- if the downstream match **has** started or completed: the correction is refused with
  `409 DOWNSTREAM_MATCHES_PLAYED`, listing the affected matches. The admin must cancel or reopen
  them first, making the blast radius explicit and deliberate.

---

## 5. Third Place Match

When `knockout.thirdPlaceMatch = true`, an extra match is created alongside the final, fed by two
slots with `sourceType = LOSER_OF` pointing at the two semi finals.

- It is part of the knockout stage and must be terminal for the stage to complete.
- It does not affect the champion.
- It is disabled by default.

`LOSER_OF` existing in the slot model is also the hook a future losers' bracket would use.

---

## 6. Champion Resolution

```
champion = winner of the match whose slot has feedsIntoSlotId = null
```

There is exactly one such slot per bracket. When the final reaches a terminal state:

1. `champion` is resolved
2. `runnerUp` = the losing finalist
3. `thirdPlace` = winner of the third-place match, if enabled
4. bracket -> `COMPLETED`, stage -> `COMPLETED`, category -> `COMPLETED`
5. if every category is complete, tournament -> `COMPLETED`
6. `category.completed` is broadcast

The champion is **derived**, never stored as an authored field. A `category_result` projection may
cache it for fast public reads, on the same cache-not-truth basis as standings snapshots.

---

## 7. Engine Interface (conceptual)

```ts
calculateBracketSize(qualifierCount: number, policy: BracketSizePolicy): BracketSize
generateBracketStructure(size: number, opts: { thirdPlaceMatch: boolean }): BracketStructure
assignSeeds(qualifiers: Qualifier[], strategy: SeedingStrategy, rng: SeededRng): SeededParticipant[]
placeParticipants(structure: BracketStructure, seeded: SeededParticipant[], byePolicy): SlotAssignment[]
propagateWinner(bracket: BracketState, matchId: string, winnerTeamId: string | null): BracketState
resolveChampion(bracket: BracketState): ChampionResult | null
recomputeBracket(structure: BracketStructure, assignments, matches: Match[]): BracketState
```

Every function is pure. `propagateWinner` takes a bracket state and returns a new one; it performs
no I/O and knows nothing about transactions.

---

## 8. Worked Example — Default Configuration

16 teams, 4 groups of 4, top 2 qualify, bracket of 8.

**Qualifiers and seeds**

| Seed | Team | Source |
|---|---|---|
| 1 | Team A1 | Group A winner (best record among winners) |
| 2 | Team B1 | Group B winner |
| 3 | Team C1 | Group C winner |
| 4 | Team D1 | Group D winner |
| 5 | Team A2 | Group A runner-up |
| 6 | Team B2 | Group B runner-up |
| 7 | Team C2 | Group C runner-up |
| 8 | Team D2 | Group D runner-up |

**Bracket (CROSS_GROUP)**

```
QF1:  A1  v  B2  --+
                   +-- SF1 --+
QF2:  C1  v  D2  --+         |
                             +-- FINAL --> CHAMPION
QF3:  B1  v  A2  --+         |
                   +-- SF2 --+
QF4:  D1  v  C2  --+
```

- No group winner meets another group winner before the semi finals.
- No two teams from the same group meet before the final.
- 7 matches total: 4 QF + 2 SF + 1 F. `bracketSize - 1`, as it must be.
- Zero byes, since 8 qualifiers exactly fill a bracket of 8.

---

## 9. Test Obligations

- `calculateBracketSize` for qualifier counts 2 through 33
- byes placed correctly for every count from 2 to 16 under `TOP_SEEDS`
- standard seeded placement matches the known orderings for sizes 2, 4, 8, 16, 32
- cross-group placement never pairs same-group teams before the semi final (for legal configurations)
- propagation across a full bracket, including a bye cascade spanning two rounds
- propagation from walkover, retirement, and disqualification results
- `NO_RESULT` blocks propagation and blocks stage completion
- correction that flips a winner, with and without downstream matches played
- `recomputeBracket` from raw matches reproduces the materialised state exactly
- champion resolution, including a bracket of size 2
- third-place match creation and completion gating
- property test: a bracket of size `n` always contains exactly `n - 1` matches (plus one if the
  third-place match is enabled), and exactly one slot has `feedsIntoSlotId = null`
