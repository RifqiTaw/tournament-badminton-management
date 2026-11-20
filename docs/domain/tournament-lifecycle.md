# Tournament Lifecycle & State Machines

> Status: Draft v1
> Scope: every state machine in the system, the guards on each transition, and the exceptional
> flows (withdrawal, walkover, retirement, correction).

---

## 1. Why State Machines

All mutation in this system flows through explicit, guarded state transitions. Nothing sets a status
field directly. This gives three properties we depend on:

1. **Illegal states are unreachable** — you cannot score a match that has not started.
2. **Transitions are testable in isolation** — they are pure functions of `(currentState, command, context)`.
3. **Transitions are the natural audit and realtime boundary** — one transition = one audit entry =
   one broadcast event.

Every transition function has the shape:

```
transition(entity, command, context) -> Result<{ nextState, events[] }, DomainError>
```

`context` carries the injected clock, the actor, and the relevant configuration. It never carries a
database handle.

---

## 2. Tournament Lifecycle

```
            +-------------------------------------------+
            |                                           v
DRAFT --> REGISTRATION_OPEN --> REGISTRATION_CLOSED --> IN_PROGRESS --> COMPLETED
  |               |                      |                   |              |
  |               |                      |                   |              | reopen (audited)
  +---------------+----------------------+-------------------+              |
                            |                                               |
                            v                                               |
                        CANCELLED <-----------------------------------------+
```

| Transition | Guard |
|---|---|
| `DRAFT -> REGISTRATION_OPEN` | at least one category exists; each category has a valid configuration (Tier 1) |
| `REGISTRATION_OPEN -> REGISTRATION_CLOSED` | none (admin decision) |
| `REGISTRATION_CLOSED -> IN_PROGRESS` | every category has `confirmedTeams >= minTeams`; every category passes Tier 2 validation; at least one stage activated |
| `IN_PROGRESS -> COMPLETED` | every category is `COMPLETED` |
| `* -> CANCELLED` | admin action with a reason; allowed from any non-terminal state |
| `COMPLETED -> IN_PROGRESS` | **reopen only** — admin action with a written reason; sets `hasBeenReopened` |

---

## 3. Category Lifecycle

```
DRAFT --> REGISTRATION --> DRAW_COMPLETE --> GROUP_STAGE --> KNOCKOUT_STAGE --> COMPLETED
                                   |                              ^
                                   +------------------------------+
                                    (SINGLE_ELIMINATION skips groups)
```

| Transition | Guard |
|---|---|
| `DRAFT -> REGISTRATION` | configuration passes Tier 1 validation |
| `REGISTRATION -> DRAW_COMPLETE` | `confirmedTeams` within `[minTeams, maxTeams]`; Tier 2 validation passes; draw executed successfully |
| `DRAW_COMPLETE -> GROUP_STAGE` | group stage activated and its matches generated |
| `GROUP_STAGE -> KNOCKOUT_STAGE` | every group match is terminal; standings computed; **no unresolved ties affecting qualification**; qualifiers resolved |
| `DRAW_COMPLETE -> KNOCKOUT_STAGE` | format is `SINGLE_ELIMINATION`; bracket seeded |
| `KNOCKOUT_STAGE -> COMPLETED` | final match is terminal; champion resolved |

The `GROUP_STAGE -> KNOCKOUT_STAGE` guard is the single most important gate in the system. It is
where standings, tie resolution, and qualification all have to agree before anything irreversible
happens.

---

## 4. Stage Lifecycle

```
PENDING --> ACTIVE --> COMPLETED
```

| Transition | Guard | Side effects |
|---|---|---|
| `PENDING -> ACTIVE` | previous stage (if any) is `COMPLETED`; configuration passes Tier 2 | freeze `configSnapshot`; generate structure (groups or bracket); generate matches; lock the governing configuration |
| `ACTIVE -> COMPLETED` | every match in the stage is terminal | compute final standings snapshot; resolve qualifiers; mark groups/bracket complete |

Reversing a stage (`ACTIVE -> PENDING`) is **not** a normal transition. It is an audited admin
`resetStage` action that deletes generated structure and matches. It is refused outright if any
match in the stage is `COMPLETED`, unless the admin also passes `force: true` with a reason — in
which case every downstream derived artefact is invalidated and recomputed.

---

## 5. Match Lifecycle

This is the state machine the scorer interacts with, and the one that needs the tightest guards.

```
                    +-------------------------------+
                    |                               |
SCHEDULED --> READY --> IN_PROGRESS --> COMPLETED    |
     |          |            |                      |
     |          |            +--> COMPLETED (walkover / retirement / disqualification)
     |          |                                   |
     +----------+-----------------------------------+--> CANCELLED
```

### 5.1 Transition Table

| From | To | Command | Guard |
|---|---|---|---|
| `SCHEDULED` | `READY` | `markReady` | both teams assigned and `ACTIVE`; court assigned; for knockout, feeding matches terminal |
| `READY` | `IN_PROGRESS` | `startMatch` | actor is assigned scorer or admin; court has no other `IN_PROGRESS` match; neither team is in another `IN_PROGRESS` match |
| `IN_PROGRESS` | `IN_PROGRESS` | `recordPoint` / `updateSetScore` | set is `IN_PROGRESS`; score deltas are legal under `scoringRulesSnapshot` |
| `IN_PROGRESS` | `IN_PROGRESS` | `completeSet` | current set score satisfies a set-win condition; match not already decided |
| `IN_PROGRESS` | `COMPLETED` | `completeMatch` | a team has reached `setsToWin` |
| `SCHEDULED` / `READY` / `IN_PROGRESS` | `COMPLETED` | `reportWalkover` | the named team is unable to play; `resultType = WALKOVER` |
| `IN_PROGRESS` | `COMPLETED` | `reportRetirement` | at least one set or point recorded; `resultType = RETIREMENT` |
| `*` (non-terminal) | `COMPLETED` | `reportDisqualification` | admin only; `resultType = DISQUALIFICATION` |
| `*` (non-terminal) | `CANCELLED` | `cancelMatch` | admin only; requires a reason |
| `COMPLETED` | `IN_PROGRESS` | `reopenMatch` | **admin only**, audited; invalidates downstream derived data |

### 5.2 Why `READY` Exists

`READY` separates "this fixture exists" from "this fixture is playable right now". It is what lets
a scorer's device show a short, correct list of startable matches without re-deriving knockout
readiness client-side, and it gives the knockout propagation engine a precise signal: filling both
slots of a match promotes it from `SCHEDULED` to `READY`.

### 5.3 Concurrency

A match is a consistency boundary. All scoring commands against one match are serialized:

- the API takes a row-level lock (`SELECT ... FOR UPDATE`) on the match for the duration of the
  transaction
- every mutation bumps `Match.revision`
- scoring commands may carry an `expectedRevision`; a mismatch returns `409 STALE_REVISION`

This is what prevents two scorer devices on the same match from silently overwriting each other.

---

## 6. Set Lifecycle

```
IN_PROGRESS --> COMPLETED
```

| Transition | Guard |
|---|---|
| create set | match is `IN_PROGRESS`; no other set is `IN_PROGRESS`; `setNumber <= bestOf`; match is not already decided |
| `IN_PROGRESS -> COMPLETED` | score satisfies the set-win condition in `scoringRulesSnapshot` |

Completing a set triggers an engine evaluation: if a team has reached `setsToWin`, the match is
completed automatically in the same transaction. The scorer never has to decide whether a match is
over — that is engine logic.

---

## 7. Registration Lifecycle

```
PENDING --> CONFIRMED --> (Team materialized)
   |
   +--> WAITLISTED --> CONFIRMED
   +--> REJECTED
   +--> CANCELLED
```

| Transition | Guard |
|---|---|
| `PENDING -> CONFIRMED` | category is in `REGISTRATION`; `confirmedTeams < maxTeams`; no player conflict within the category |
| `PENDING -> WAITLISTED` | category is at capacity |
| `WAITLISTED -> CONFIRMED` | capacity has freed up; category draw not yet complete |
| `* -> REJECTED / CANCELLED` | no team has been materialized, or the team has played no matches |

---

## 8. Exceptional Flows

### 8.1 Team Withdrawal

**Question resolved: what happens when a team withdraws?**

Withdrawal is `Team.status -> WITHDRAWN`. What happens to its matches depends on *when*:

**Before the draw** — the team is simply removed from the participant pool. No matches exist yet.
If the registration was confirmed, it is cancelled and a waitlisted registration may be promoted.

**After the draw, before any of its matches are played** — V1 default `WITHDRAW_BEFORE_PLAY`:
the team stays in the group as a placeholder and **all of its matches become walkovers** to its
opponents. The group's shape is preserved, which keeps the fixture list and standings arithmetic
stable. The alternative — re-drawing the group — is rejected for V1 because it invalidates a
published schedule.

**After it has played at least one match** — V1 default `KEEP_PLAYED_RESULTS`:

- completed matches **stand** as played
- remaining matches become walkovers to the opponents
- the team remains in the standings table, marked `WITHDRAWN`, and is ineligible to qualify

**A withdrawn team's qualifying place passes to the next eligible team.** It does not shrink the
bracket. If the withdrawn team's record would otherwise have put it in a qualifying position, the
next `ACTIVE` team in that group's finishing order takes the place instead:

```
Group A, top 2 qualify:
  1st  A1  (WITHDRAWN)   -> ineligible, skipped
  2nd  A2                -> qualifies
  3rd  A3                -> qualifies, taking the place A1 vacated
  4th  A4                -> eliminated
```

The group still contributes `topNPerGroup` qualifiers, so the bracket keeps the size and shape the
configuration predicted. The alternative — letting the group send one fewer team — would change the
qualifier count after the fact, resize the bracket, and introduce byes that nobody planned for.
Withdrawal should cost the withdrawing team its place, not reshape the tournament around it.

The withdrawn team still appears in the published table with its real record and a `WITHDRAWN`
marker; only its `qualificationStatus` is forced to `ELIMINATED`.

**Opt-in: `VOID_ALL_RESULTS` (the BWF group-stage rule).** The admin may instead choose, per
withdrawal or disqualification, to remove every *group* result involving the team. Each of its group
matches — played, scheduled or on court — is cancelled (`CANCELLED`, result cleared, rubbers of a
team tie cancelled with it), so no opponent keeps a win over, or a walkover from, someone who left.
Standings are derived, so nothing else changes: the leaver stays in the table marked `WITHDRAWN` with
no record, ranked below every other team. What each cancelled match held is kept in the audit entry
(`beforeState.voidedMatches`) and its game scores stay on file.

Limits, enforced by the API: it applies only while the group stage is not `COMPLETED` (afterwards the
qualifiers are fixed, so its results are history), and not to relay categories (whose results are
locked once final). Knockout matches are unaffected by the choice and still become walkovers. The
default stays `KEEP_PLAYED_RESULTS`.

**In the knockout stage** — the opponent advances by walkover. If a withdrawal occurs in a slot
whose match is not yet `READY`, the opponent is propagated forward as soon as the slot resolves.

**If withdrawal makes a group unviable** (fewer than 2 active teams), the group is completed with
whatever results exist and the admin is warned that qualification from that group is degraded.

### 8.2 Walkover

**Question resolved: what happens when a match is walkover?**

A walkover is a match that was never contested, because one team did not appear or is unable to play.

- `status = COMPLETED`, `resultType = WALKOVER`
- `winnerTeamId` = the team that was present
- a `walkoverAgainstTeamId` field records who forfeited
- **no real sets are stored**

Standings credit is governed by `scoring.walkoverPolicy`:

| Policy | Wins | Sets | Points |
|---|---|---|---|
| `CREDIT_MINIMUM_WIN` *(V1 default)* | win for the present team | `setsToWin` – 0 | **not counted** in point differentials |
| `CREDIT_FULL_SCORE` | win | `setsToWin` – 0 | synthetic maximum scoreline counted (e.g. 21-0 per set) |
| `NO_CREDIT` | win | 0 – 0 | not counted |

`CREDIT_MINIMUM_WIN` is the V1 default because counting synthetic 21-0 scorelines lets an
uncontested match distort point-difference tie breakers more than any real match could. The
`countWalkoverPoints` flag in `StandingsRules` is the single switch that controls this, and the
standings engine must honour it consistently in both the main table and head-to-head mini-tables.

A walkover can be reported from `SCHEDULED`, `READY`, or `IN_PROGRESS`. Reporting one from
`IN_PROGRESS` discards any partial set data (the discarded data is preserved in `MatchEvent`).

### 8.3 Retirement

**Question resolved: what happens when a player retires?**

A retirement is a match that **started** and could not be finished — injury, illness, or a player
leaving the court.

- `status = COMPLETED`, `resultType = RETIREMENT`
- `winnerTeamId` = the opponent of the retiring team
- `retiredTeamId` records who retired
- completed sets **stand exactly as played**
- the in-progress set is stored with the score at the moment of retirement, marked
  `status = COMPLETED` with `winnerTeamId = null` (an incomplete set has no winner)

Standings credit is governed by `scoring.retirementPolicy`:

| Policy | Behaviour |
|---|---|
| `KEEP_PLAYED_SETS` *(V1 default)* | real sets count; the partial set counts for points but not for set tally |
| `AWARD_REMAINING_SETS` | opponent is credited the remaining sets needed to reach `setsToWin` |
| `TREAT_AS_WALKOVER` | discard scores, treat as a walkover |

`KEEP_PLAYED_SETS` is the default because it preserves what actually happened on court, which is the
system's overriding principle. The result is that a retired match may show a set tally like 1–0 even
though `setsToWin` is 2 — this is correct and intentional, and the UI labels it `RET`.

**Retirement vs walkover** is a meaningful distinction, not a cosmetic one: a walkover was never
played, a retirement was. They are separate `resultType` values so that reports and tie breakers can
treat them differently.

### 8.4 Score Correction

**Question resolved: how is score correction handled?**

Correction has two tiers, separated by whether the match is still live.

**Tier 1 — Scorer correction (live match)**

While `status = IN_PROGRESS`, the assigned scorer may:

- adjust the current set's score directly (`updateSetScore`)
- undo the last recorded point (`undoLastPoint`)
- reopen the set they just completed, if the match is not yet complete

> **Known V1 limitation — `undoLastPoint` is approximate.**
>
> The engine stores a set as a running score (`homeScore`, `awayScore`), not as a sequence of
> points. From a score alone it is impossible to know which side scored last, so the domain engine
> decrements the **leading** side — the only choice that can never produce a negative score.
>
> At 11-9, undo gives 10-9. That is right when the home side has just scored and wrong when the
> away side has. The scorer's recourse is `updateSetScore`, which sets the score explicitly and is
> always exact.
>
> Making undo exact requires the point-by-point `MatchEvent` history, which the application layer
> owns and which is **not implemented in V1**. Once `MatchEvent` exists, `undoLastPoint` becomes
> "pop the last `SCORE_UPDATED` event and replay", and this approximation can be removed without
> changing the command's signature. Until then the scorer UI should present undo as a convenience
> and make direct score correction equally reachable.

These are normal operations, recorded as `MatchEvent` rows, and require no special permission. Errors
during live scoring are routine and must not need an administrator.

**Tier 2 — Admin correction (completed match)**

Once `status = COMPLETED`, the scorer can do nothing. An admin uses:

```
POST /api/v1/admin/matches/:id/correct
{ sets: [...], resultType, winnerTeamId, reason }   // reason required
```

The application layer then, in **one transaction**:

1. writes an `AuditLogEntry` with the full before/after state and the reason
2. appends a `MatchEvent` of type `ADMIN_CORRECTION`
3. applies the corrected scores and re-validates them against `scoringRulesSnapshot`
4. **invalidates and recomputes every derived artefact downstream**: the group's standings snapshot,
   and — if the corrected match changed a winner in the knockout — bracket propagation from that
   slot forward
5. bumps `Match.revision` and broadcasts the change

Step 4 is the reason standings and brackets are modelled as derived data. Correction is a
recomputation, not a manual patch of a stored table.

**Guardrail:** if a correction would change the winner of a knockout match whose downstream matches
have already been played, the API refuses with `409 DOWNSTREAM_MATCHES_PLAYED` and lists them. The
admin must explicitly cancel or reopen those matches first. The system will not silently rewrite a
bracket out from under results that already happened.

### 8.5 Administrative Audit

**Question resolved: how are administrative corrections audited?**

Every state-changing admin action writes an append-only `AuditLogEntry`:

| Field | Meaning |
|---|---|
| `id`, `occurredAt` | when |
| `actorId`, `actorRole` | who |
| `action` | `MATCH_CORRECTED`, `TEAM_WITHDRAWN`, `CONFIG_OVERRIDDEN`, `TIE_RESOLVED`, `STAGE_RESET`, `TOURNAMENT_REOPENED`, … |
| `entityType`, `entityId` | what |
| `tournamentId`, `categoryId` | scope, for filtering |
| `beforeState`, `afterState` | JSON snapshots of the affected entity |
| `reason` | free text, **required** for corrections and overrides |
| `requestId` | correlates with API logs |

Rules:

- the audit log is **append-only** — no `UPDATE`, no `DELETE` (enforced by database permissions)
- audit writes happen in the **same transaction** as the change, so an audited action can never be
  half-recorded
- audit entries are admin-visible through the API and are never exposed publicly
- `MatchEvent` is the fine-grained, in-match history; `AuditLogEntry` is the coarse-grained,
  cross-entity administrative history. Both exist, and they serve different readers.

---

## 9. Match State Transition Control

**Question resolved: how are match state transitions controlled?**

Three layers, each doing one job:

1. **Domain layer (engine)** — owns the transition table. A pure function decides whether a command
   is legal given the current state and configuration. No I/O.
2. **Application layer** — loads the aggregate inside a transaction with a row lock, calls the
   engine, persists the result, writes audit/events, and publishes the broadcast. This is the only
   layer that knows about transactions.
3. **API layer** — authenticates, authorises by role and assignment, validates the request body with
   Zod, and maps `DomainError` to an HTTP status.

Authorisation by role:

| Command | Admin | Scorer (assigned) | Public |
|---|---|---|---|
| `markReady` | yes | yes | no |
| `startMatch` | yes | yes | no |
| `updateSetScore`, `completeSet`, `undoLastPoint` | yes | yes | no |
| `completeMatch` | yes | yes | no |
| `reportWalkover`, `reportRetirement` | yes | yes | no |
| `reportDisqualification`, `cancelMatch` | yes | no | no |
| `correctMatch`, `reopenMatch` | yes | no | no |

A scorer may only act on a match where they are the `assignedScorerId`, or (if assignment is
court-based) on the match currently on their assigned court.

---

## 10. Realtime Update Model

**Question resolved: how should realtime updates conceptually work?**

### 10.1 Principles

1. **PostgreSQL is the only source of truth.** Socket.IO is a notification channel, never a data
   store. A client that misses every event and reloads must end up in exactly the right state.
2. **Events are published after commit.** If the transaction rolls back, nothing is broadcast.
3. **Events carry a compact payload plus a revision**, so a client can usually update in place, and
   can always detect that it is behind and refetch.
4. **Delivery is at-least-once.** Clients must be idempotent: apply an event only if
   `event.revision > local.revision`.

### 10.2 Flow

```
Scorer UI
   |  POST /api/v1/scorer/matches/:id/sets/:n   (HTTP, authenticated)
   v
Express API  --> Application Layer --> [ Engine (pure) ]
                        |
                        +--> PostgreSQL transaction
                        |      - update match + sets
                        |      - recompute standings snapshot
                        |      - propagate bracket if needed
                        |      - write MatchEvent / AuditLogEntry
                        |
                       COMMIT
                        |
                        +--> EventPublisher (after commit)
                                |
                                v
                          Socket.IO server
                                |
            +-------------------+--------------------+
            v                                        v
   room: tournament:{id}                     room: match:{id}
   (public scoreboard, admin dashboard)      (live match detail view)
```

### 10.3 Rooms

| Room | Subscribers | Events |
|---|---|---|
| `tournament:{tournamentId}` | public schedule, admin dashboard | `match.started`, `match.completed`, `standings.updated`, `bracket.updated`, `stage.completed` |
| `category:{categoryId}` | category views | same, filtered |
| `match:{matchId}` | live match view, scorer | `set.updated`, `set.completed`, `match.completed` |
| `admin:{tournamentId}` | admins only | everything above plus `audit.recorded` |

Public rooms never carry PII. Room membership for admin rooms is authorised on connect.

### 10.4 Event Shape

```json
{
  "type": "set.updated",
  "tournamentId": "...",
  "categoryId": "...",
  "matchId": "...",
  "revision": 42,
  "occurredAt": "2026-09-20T09:15:00Z",
  "payload": { "setNumber": 2, "homeScore": 19, "awayScore": 17 }
}
```

### 10.5 Client Rules

- On connect or reconnect: **fetch the current state over HTTP first**, then subscribe. Never build
  state from events alone.
- On event: ignore it if `revision <= localRevision`; apply it if `revision === localRevision + 1`;
  refetch if `revision > localRevision + 1` (a gap means a missed event).
- The scorer UI writes over **HTTP only**. Sockets are one-directional for data (server to client).
  This keeps a single, auditable, validated write path, and means a scorer with a flaky socket can
  still score correctly.

### 10.6 Explicitly Out of Scope for V1

Offline-first scoring with local queueing, CRDT merge of concurrent scores, socket-based writes,
horizontal Socket.IO scaling with a Redis adapter. The last one is a known future need and is noted
in [decisions.md](../architecture/decisions.md); V1 runs a single Socket.IO instance.
