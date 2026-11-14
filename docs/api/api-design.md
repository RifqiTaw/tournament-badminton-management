# API Design

> Status: Draft v1 — **structure and contracts only**
> No routes, handlers, or middleware have been implemented in this phase.

---

## 1. Principles

1. **Versioned** — everything lives under `/api/v1`. A breaking change means `/api/v2`.
2. **Resource-oriented, with explicit action endpoints where a state transition is not a CRUD
   operation.** Starting a match is not `PATCH { status: "IN_PROGRESS" }`; it is
   `POST /matches/:id/start`. Named actions carry guards, authorisation and audit semantics that a
   generic field update cannot.
3. **Three audiences, three surfaces** — `/public`, `/admin`, `/scorer`. The path segment states
   the intended reader, so authorisation and response shape are obvious at a glance.
4. **Validated once** — request and response schemas come from `packages/contracts` and are shared
   with the frontend.
5. **Thin handlers** — authenticate, authorise, validate, call one use case, map the result. No
   tournament rules in a route file, ever.

---

## 2. Surface Map

```
/api/v1
├── /auth                      login, register, refresh, logout, me
│
├── /public                    UNAUTHENTICATED, read-only, cacheable
│   └── /tournaments
│        ├── /:slug
│        ├── /:slug/categories
│        ├── /:slug/schedule
│        ├── /:slug/live
│        └── /categories/:categoryId
│             ├── /standings
│             ├── /bracket
│             ├── /matches
│             ├── /teams
│             └── /champion
│
├── /communities                AUTHENTICATED — tenant management (multi-community migration)
│   ├── /                       create, list mine
│   └── /:communityId
│        ├── /members
│        └── /invitations
│
├── /invitations                 /:token/preview is PUBLIC; /:token/accept requires auth
│   └── /:token
│
├── /admin                      per-resource tenant authorisation, not a global role — see below
│   ├── /tournaments
│   ├── /categories
│   ├── /configurations
│   ├── /players
│   ├── /registrations
│   ├── /teams
│   ├── /stages
│   ├── /groups
│   ├── /brackets
│   ├── /matches
│   ├── /courts
│   ├── /users/:id/assignments   (scorer assignments only — no user list/creation endpoint)
│   └── /audit
│
└── /scorer                     AUTHENTICATED — per-match authority, not a global role
    └── /matches
         ├── /assigned
         └── /:id/...
```

---

## 3. Authentication & Authorisation

There is no global role. `Community` is the tenant boundary; authority is granted per community via
`CommunityMembership` (`OWNER`/`ADMIN`/`MEMBER`), and the same user may hold different roles in
different communities. Scoring authority is separate again and per tournament/match/court
(`ScorerAssignment`), independent of community role. See
[architecture.md §6 "Multi-Community Tenancy"](../architecture/architecture.md) and
`apps/api/src/application/tenant-access.ts`.

### Endpoints

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/v1/auth/register` | email + password + full name → identity-only account (no role, no community; there is no "first admin" bootstrap) |
| `POST` | `/api/v1/auth/login` | email + password → access token (short-lived) + refresh token (httpOnly cookie) |
| `POST` | `/api/v1/auth/refresh` | rotate the access token |
| `POST` | `/api/v1/auth/logout` | invalidate the refresh token |
| `GET` | `/api/v1/auth/me` | current user, every community the user belongs to (with role), and scorer assignments |

### Rules

- `/public/**` requires no authentication and must never return PII (contact details, payment
  status, audit data).
- `/communities/**` requires authentication. Creating a community atomically grants the creator
  `OWNER`. Member/invitation management under `/communities/:communityId/**` requires `OWNER` or
  `ADMIN` in that specific community.
- `GET /invitations/:token/preview` is public (the invitee may not have an account yet);
  `POST /invitations/:token/accept` requires authentication, and the authenticated account's email
  must match the invitation's.
- `/admin/**` resolves the touched resource → its owning tournament → that tournament's community →
  the caller's membership in it, and requires `OWNER` or `ADMIN` — per resource, per request, never
  a role cached on the access token. A community id supplied by the client (e.g. creating a
  tournament) is verified against the caller's own membership before being trusted.
- `/scorer/**` requires authentication **and** authority over the specific match — either
  `assignedScorerId = user.id`, an active `ScorerAssignment` covering that match's category/court, or
  `OWNER`/`ADMIN` in the community that owns the match's tournament.
- Authorisation failures return `403` with a stable code; they never leak whether an entity exists
  (a `404` is returned for entities outside the caller's scope).

---

## 4. Public API

Read-only, unauthenticated, and the only surface that should be CDN-cached.

| Method | Path | Returns |
|---|---|---|
| `GET` | `/public/tournaments` | published tournaments (paginated) |
| `GET` | `/public/tournaments/:slug` | tournament detail, categories, courts, status |
| `GET` | `/public/tournaments/:slug/categories` | categories with status and progress |
| `GET` | `/public/tournaments/:slug/schedule` | matches; filters `?date=&courtId=&categoryId=&status=` |
| `GET` | `/public/tournaments/:slug/live` | currently `IN_PROGRESS` matches with live set scores |
| `GET` | `/public/categories/:categoryId` | category detail with its effective format summary |
| `GET` | `/public/categories/:categoryId/teams` | teams and their players as frozen at confirmation (name, display name, grade, club, city/country — **no contact or private data**) |
| `GET` | `/public/categories/:categoryId/groups` | groups with memberships |
| `GET` | `/public/categories/:categoryId/standings` | standings for every group in the category |
| `GET` | `/public/categories/:categoryId/matches` | all matches; filter `?stage=&groupId=&round=` |
| `GET` | `/public/categories/:categoryId/bracket` | full bracket: rounds, slots, matches, results |
| `GET` | `/public/categories/:categoryId/champion` | champion, runner-up, third place (404 until decided) |
| `GET` | `/public/matches/:id` | match detail with sets |

### Caching

| Resource | Policy |
|---|---|
| Completed tournament data | `Cache-Control: public, max-age=3600` |
| Standings, bracket (in progress) | `max-age=10, stale-while-revalidate=30` |
| Live matches | `no-store` — this is what the socket is for |
| Schedule | `max-age=30` |

### Public Projection Rules

Public responses are built by explicit projection functions, not by serialising entities. They
**never** include: contact email or phone, payment status, internal notes, audit entries, scorer
identities, or raw configuration documents. A summarised, human-readable rule description
(`"Best of 3 to 21, win by 2, max 30"`) is exposed instead of the config JSON.

---

## 5. Admin API

### 5.1 Tournaments

| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/tournaments` | `?communityId=` (required) — all tournaments in that community, including drafts |
| `POST` | `/admin/tournaments` | create; body includes `communityId`, verified against the caller's own membership before creation |
| `GET` | `/admin/tournaments/:id` | detail |
| `PATCH` | `/admin/tournaments/:id` | update mutable fields |
| `DELETE` | `/admin/tournaments/:id` | only while `DRAFT` |
| `POST` | `/admin/tournaments/:id/publish` | → `REGISTRATION_OPEN` |
| `POST` | `/admin/tournaments/:id/close-registration` | → `REGISTRATION_CLOSED` |
| `POST` | `/admin/tournaments/:id/start` | → `IN_PROGRESS` |
| `POST` | `/admin/tournaments/:id/complete` | → `COMPLETED` (guards: all categories complete) |
| `POST` | `/admin/tournaments/:id/cancel` | body: `{ reason }` |
| `POST` | `/admin/tournaments/:id/reopen` | body: `{ reason }` — audited, sets `hasBeenReopened` |

### 5.2 Categories

| Method | Path | Notes |
|---|---|---|
| `GET` / `POST` | `/admin/tournaments/:id/categories` | list / create |
| `GET` / `PATCH` / `DELETE` | `/admin/categories/:id` | delete only while `DRAFT` |
| `POST` | `/admin/categories/:id/validate` | run Tier 1 + Tier 2 validation, return warnings and errors **without mutating anything** |

`validate` exists so the admin UI can show "this configuration will produce 4 groups of 4, 8
qualifiers, a bracket of 8, 0 byes" before anything is committed.

### 5.3 Configuration

| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/categories/:id/configuration` | effective configuration |
| `PUT` | `/admin/categories/:id/configuration` | replace; rejected if locked |
| `GET` | `/admin/categories/:id/configuration/versions` | version history |
| `POST` | `/admin/categories/:id/configuration/override` | body: `{ config, reason }` — forces a change to a locked config; audited; triggers recomputation |
| `GET` | `/admin/configuration/defaults` | the default example configuration, as a starting template |

### 5.4 Players & Registrations

Players are **global master identities** (player directory). Every player route names the
**acting** community — the one the caller administers — and requires OWNER/ADMIN in it. That
community is *who is asking*, never *who owns the player*: no community owns one.

| Permission | Requires |
|---|---|
| search / read directory, register a player | OWNER/ADMIN of the acting community — regardless of which community created or stewards the player, or its club |
| edit shared identity (name, grade, city/country) or affiliations | OWNER/ADMIN of the acting community **and** its `player_stewardships` row for that player |
| read/write a private profile | OWNER/ADMIN of exactly the community named in the URL |

Registering, selecting, affiliating or saving a private profile never grants stewardship.

| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/players` | `?communityId=` (acting, required) `&q=&club=&gradeLabel=&scope=ALL\|MANAGED\|REGISTERED&page=&pageSize=` — DB-paginated `PlayerDirectorySummary`; shared fields only; archived players excluded |
| `GET` | `/admin/players/:id` | `?communityId=` — `PlayerDirectoryDetail` (+ affiliation history, `isManagedByActingCommunity`) |
| `POST` | `/admin/players` | body: `{ communityId, fullName, …shared, club: NONE\|EXISTING\|NEW, privateProfile? }`. Creates the global player + `CREATED` stewardship + affiliation + private profile atomically; never a registration. Send `Idempotency-Key` so retries can't duplicate |
| `PATCH` | `/admin/players/:id` | `?communityId=` — shared identity only; steward-only (`403 FORBIDDEN` otherwise) |
| `POST` | `/admin/players/:id/affiliations` | `?communityId=` — `{ club: EXISTING\|NEW, isPrimary }`; a new primary ends the current one (history kept); steward-only |
| `POST` | `/admin/players/:id/affiliations/:affiliationId/end` | `?communityId=` — ends a current affiliation (independent when none remain); steward-only |
| `GET` / `PUT` | `/admin/communities/:communityId/player-profiles/:playerId` | that community's `CommunityPlayerPrivateProfile` (email, phone, birth date, gender, notes); `GET` returns empty fields with `updatedAt: null` when none exists |
| `GET` | `/admin/clubs` | `?communityId=&q=` — global clubs, paginated |
| `POST` | `/admin/clubs` | `{ communityId, name, city? }` — clubs are independent of communities; names are not unique. (No club edit endpoint in V1.) |
| `GET` | `/admin/categories/:id/registrations` | filter `?status=`; players appear as event-time `RegistrationPlayerSnapshot`s — never another community's private data |
| `POST` | `/admin/categories/:id/registrations` | create (admin enters on behalf of players); any global player may be registered; captures snapshots |
| `POST` | `/admin/registrations/:id/refresh-snapshot` | explicit re-capture from the master player; only while `PENDING`/`WAITLISTED` (`409` otherwise) |
| `POST` | `/admin/registrations/:id/confirm` | → `CONFIRMED`, materializes a `Team` and freezes the snapshots into its members |
| `POST` | `/admin/registrations/:id/reject` | body: `{ reason }` |
| `POST` | `/admin/registrations/:id/waitlist` | → `WAITLISTED` |
| `DELETE` | `/admin/registrations/:id` | cancel; refused if the team has played |

### 5.5 Teams

| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/categories/:id/teams` | |
| `PATCH` | `/admin/teams/:id` | display name, seed, club |
| `POST` | `/admin/teams/:id/withdraw` | body: `{ reason }` — applies the withdrawal policy |
| `POST` | `/admin/teams/:id/disqualify` | body: `{ reason }` |
| `POST` | `/admin/categories/:id/teams/seeds` | bulk seed assignment |

### 5.6 Stages, Draw & Structure

| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/categories/:id/stages` | |
| `POST` | `/admin/categories/:id/stages` | create the stage plan from the configuration |
| `POST` | `/admin/stages/:id/preview-draw` | **dry run** — returns the groups that would be produced, without persisting |
| `POST` | `/admin/stages/:id/activate` | freeze config, run the draw, generate structure and matches |
| `POST` | `/admin/stages/:id/complete` | guards: all matches terminal |
| `POST` | `/admin/stages/:id/reset` | body: `{ reason, force? }` — destructive, audited |
| `GET` | `/admin/stages/:id/groups` | |
| `PATCH` | `/admin/groups/:groupId/memberships` | manual placement / replacement |
| `POST` | `/admin/groups/:groupId/tie-break` | record a `TieBreakDecision` |
| `POST` | `/admin/categories/:id/standings/recompute` | force a rebuild of the snapshot |

### 5.7 Qualification & Bracket

| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/categories/:id/qualification` | current qualifiers, or a structured `blocked` reason |
| `POST` | `/admin/stages/:id/bracket/preview` | dry run: size, byes, first-round pairings |
| `POST` | `/admin/stages/:id/bracket/generate` | create the bracket and seed it |
| `PATCH` | `/admin/bracket-slots/:id` | manual slot assignment (`MANUAL` seeding only) |
| `POST` | `/admin/brackets/:id/recompute` | rebuild propagation from match results |

### 5.8 Matches (admin)

| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/matches` | filters: `?tournamentId=&categoryId=&status=&courtId=&date=` |
| `GET` | `/admin/matches/:id` | full detail including sets; point events are not stored in V1 |
| `PATCH` | `/admin/matches/:id/schedule` | `{ courtId?, scheduledAt?, expectedScheduleRevision? }` — validated by `@tournament/scheduler`; captures `plannedDurationMinutes`; `SCHEDULE_LOCKED` while pinned |
| `POST` | `/admin/matches/:id/assign-scorer` | `{ userId }` |
| `POST` | `/admin/matches/:id/cancel` | `{ reason }` |
| `POST` | `/admin/matches/:id/correct` | `{ sets, resultType, winnerTeamId, reason }` — **reason required** |
| `POST` | `/admin/matches/:id/reopen` | `{ reason }` — back to `IN_PROGRESS` |
| `POST` | `/admin/categories/:id/schedule/auto` | bulk auto-assign courts and times; whole plan validated, refused atomically; skips pinned matches; `expectedScheduleRevision?` |
| `POST` / `DELETE` | `/admin/matches/:id/schedule-lock` | pin / unpin a complete booking of a not-yet-started fixture; body `{ expectedScheduleRevision? }` may be omitted |

### 5.8a Scheduling inputs and draft runs (Phases S2–S5)

Admin-only; nothing here appears in the public API. Every mutation takes the tournament's schedule
lock, accepts an optional `expectedScheduleRevision` (`409 STALE_REVISION` when it no longer matches),
increments `scheduleRevision`, writes an audit row, and answers with the refreshed settings.

| Method | Path | Notes |
|---|---|---|
| `GET` / `PATCH` | `/admin/tournaments/:id/scheduling` | settings (`minRestMinutes`, `bufferMinutes`), revision, per-category durations, sessions, court closures with the bookings they hit, bookings outside sessions |
| `POST` | `/admin/tournaments/:id/sessions` | `{ label, startsAt, endsAt }`; sessions may touch, never overlap |
| `PATCH` / `DELETE` | `/admin/sessions/:id` | |
| `POST` | `/admin/courts/:id/unavailability` | `{ startsAt, endsAt, reason }`; never moves a booking, reports the ones it hits |
| `DELETE` | `/admin/court-unavailability/:id` | |
| `POST` | `/admin/tournaments/:id/schedule-runs` | generate a DRAFT run with the solver (Phase S3, below) |
| `GET` | `/admin/tournaments/:id/schedule-runs` | draft schedule runs, newest first |
| `GET` | `/admin/schedule-runs/:id` | one run with its assignments and `current` (still at its base revision) |
| `GET` | `/admin/tournaments/:id/schedule-board` | the planner board (Phase S5): every non-rubber fixture with booking, effective `durationMinutes` (captured or estimated), `rubbers`, lock, `movable`/`lockable`, team labels; courts; tournament `timezone`; `scheduleRevision`; newest run. Read-only, one snapshot |
| `GET` | `/admin/schedule-runs/:id/preview` | the run beside the live schedule (Phase S4, below) |
| `POST` | `/admin/schedule-runs/:id/validate` / `apply` / `discard` | Phase S4, below |

A category's `matchDurationMinutes` (via `PATCH /admin/categories/:id`) stays editable after the
draw; the tournament's via `PATCH /admin/tournaments/:id`.

**Generating a draft run (Phase S3).** `POST /admin/tournaments/:id/schedule-runs` (idempotency
key honoured) plans a DRAFT run with the scheduling solver and answers `201` with the run, in the
same shape as `GET /admin/schedule-runs/:id`. Nothing public changes, and `scheduleRevision` does
not move.

**Body.** Every field is optional:

| Field | Default | Notes |
|---|---|---|
| `seed` | 1 | uint32 |
| `startAt` | now | |
| `endAt` | end of the last session | required without sessions: the solver never invents working hours |
| `categoryIds` | every category | |
| `courtIds` | every live, available court | |
| `keepExistingBookings` | `false` | |
| `provisionalParticipants` | `AVOID` | or `IGNORE` |
| `granularityMinutes` | 5 | 1–60 |
| `maxIterations` | 1500 | 0–3000; with a fixed server cap of 60 000 slot searches, this bounds CPU time (≈2.5 s for 256 fixtures, ≈1.4 s for 128 at the cap, on a development laptop) |
| `weights` | see the scheduler README | `makespan`, `resourceIdle`, `participantWait`, `utilizationImbalance`, `lateness`, `changedAssignments`; each 0–1000 |
| `expectedScheduleRevision` | none | |

**How a request is processed.**
1. The scheduling snapshot is read in one `REPEATABLE READ` read-only transaction.
2. The solver runs with no transaction open.
3. The run is stored under the schedule lock, but only if the revision **and** the planning-input hash still match the snapshot. A match finished or cancelled meanwhile changes the hash without moving the revision. Otherwise the answer is `409 STALE_REVISION` and nothing is stored.

**Assignments.** The run holds one assignment per planned fixture:
- a placed fixture has a court, a time and `plannedDurationMinutes`;
- an unplaced fixture has all three null;
- locked and in-progress bookings are carried over exactly, flagged `locked`.

**`metrics`** (typed as `generatedScheduleRunMetricsSchema`):
- `status` (`COMPLETE`/`PARTIAL`), `valid` and `optimality: NOT_PROVEN`;
- `inputFingerprint` and `participantCoverage`;
- `quality` (greedy and final metrics), `capacity` and `statistics` (including `elapsedMs`);
- `unscheduled`: per fixture, reasons with `code`, `certainty` (`PROVEN`/`HEURISTIC`) and an Indonesian `message`.

**`violations`** (`scheduleRunFindingSchema[]`): validator findings, each with `severity`:
- `ERROR`: never expected;
- `WARNING`: a possible knockout-winner clash;
- `BASELINE`: a conflict already in the live schedule.

**Errors.**
- `400 VALIDATION_FAILED`: no sessions and no `endAt`, or no courts.
- `404`: a foreign category or court.
- `403`: another community.

**Reviewing and applying a run (Phase S4).** All four endpoints take `tenant('scheduleRun')`. An unknown run answers `404`; a run of another community answers `403`.

| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/schedule-runs/:id/preview` | the run summary plus `fixtures[]` (per fixture: `classification`, `current` and `proposed` booking, `locked`, Indonesian `explanation`, `findingCodes`), `counts` per classification, and `validation` (as below); read-only |
| `POST` | `/admin/schedule-runs/:id/validate` | `scheduleRunValidationSchema` (see below); writes nothing |
| `POST` | `/admin/schedule-runs/:id/apply` | body `{ expectedScheduleRevision (required), acknowledgeWarnings? }`; idempotency key honoured; answers `{ run, previousScheduleRevision, scheduleRevision, changedMatchIds, warnings, participantCoverage }` |
| `POST` | `/admin/schedule-runs/:id/discard` | body optional; DRAFT → DISCARDED |

**Validation response.** `scheduleRunValidationSchema` contains:
- `eligible` and `stale`;
- `blockers[]`, each `{ code, reason, message, matchIds }`, where `code` is what an apply would answer;
- `conflicts` and `warnings`, plus `needsConfirmation`;
- `participantCoverage` and `unresolvedMatchIds`;
- `lockedConflictMatchIds` and `missingMatchIds`;
- `summary`.

It is advisory: apply re-checks everything under the schedule lock.

**Classifications.**

| Classification | Meaning |
|---|---|
| `NEWLY_SCHEDULED` | had no booking; the run gives it one |
| `RESCHEDULED` | court, time or duration differs |
| `UNCHANGED` | the booking stays as it is |
| `PRESERVED_LOCKED` | locked or in progress, kept |
| `UNSCHEDULED` | the solver could not place it |
| `CONFLICTED` | the fixture is closed, started, newly locked differently, or its proposal breaks a live hard constraint |

**Apply errors.** Apply refuses, rolling back everything, with:

| Status | Code | When |
|---|---|---|
| `400` | `VALIDATION_FAILED` | no `expectedScheduleRevision` |
| `409` | `SCHEDULE_RUN_APPLIED` | already applied; a retry changes nothing |
| `409` | `SCHEDULE_RUN_DISCARDED` | the run was discarded |
| `409` | `STALE_REVISION` | the expected revision is not current |
| `409` | `SCHEDULE_RUN_PARTIAL` | the run leaves fixtures unplaced; partial apply is not offered |
| `409` | `SCHEDULE_RUN_STALE` | the revision or planning-input hash moved since generation, a planned fixture closed or started, a fixture is missing, or a duration changed |
| `409` | `SCHEDULE_LOCKED` | a fixture was locked differently since generation |
| `409` | `COURT_OCCUPIED` / `TEAM_ALREADY_PLAYING` / `SCHEDULE_CONFLICT` / `COURT_UNAVAILABLE` | the live hard re-validation fails |
| `409` | `SCHEDULE_RUN_NEEDS_CONFIRMATION` | possible knockout-winner clashes not acknowledged |

`details.blockers` lists every reason.

**Success.**
- The schedule revision moves once, and only if a booking changed.
- One `APPLY_SCHEDULE_RUN` audit row holds every before/after booking.
- After commit, these events are published: `tournament.changed`, `category.changed` per affected category, and `match.changed` per written fixture and rubber when there are at most 50.
- The public schedule shows applied bookings only; drafts are never served.

**Discard.** Discarding an applied or discarded run answers `SCHEDULE_RUN_APPLIED` or `SCHEDULE_RUN_DISCARDED`.

### 5.9 Courts, Scorer Assignments, Audit

There is no `GET`/`POST /admin/users` — no global user list or admin-created account. A user becomes
a scorer by being assigned; who may be assigned is anyone already a member of the assignment's
community (verified server-side against `community_memberships`, not by any role on the account).

| Method | Path | Notes |
|---|---|---|
| `GET` / `POST` | `/admin/tournaments/:id/courts` | |
| `PATCH` / `DELETE` | `/admin/courts/:id` | delete refused while referenced by a non-terminal match |
| `POST` | `/admin/users/:id/assignments` | scorer assignment (court / category scoped); target user must already belong to the assignment's community |
| `GET` | `/admin/audit` | filters: `?tournamentId=` (required) `&entityType=&entityId=&actorId=&from=&to=` |

### 5.10 Communities & Invitations

Not under `/admin/**` — these routes manage the tenants themselves, not a tenant's tournament data
— but documented here alongside the rest of the authenticated surface (multi-community migration).

| Method | Path | Notes |
|---|---|---|
| `POST` | `/communities` | `{ name, slug }` — creates a community, atomically grants the creator `OWNER` |
| `GET` | `/communities` | every community the caller belongs to, with their role in each |
| `GET` | `/communities/:communityId/members` | any member (`OWNER`/`ADMIN`/`MEMBER`) may view |
| `PATCH` | `/communities/:communityId/members/:membershipId` | `{ role }` — `OWNER`/`ADMIN` only; only an `OWNER` may grant or touch `OWNER`; a community always keeps at least one `OWNER` |
| `DELETE` | `/communities/:communityId/members/:membershipId` | same rules as above |
| `POST` | `/communities/:communityId/invitations` | `{ email, role: 'ADMIN' \| 'MEMBER' }` — `OWNER`/`ADMIN` only; response includes the raw token once, never again (there is no email delivery in V1 — the caller builds the acceptance link) |
| `GET` / `DELETE` | `/communities/:communityId/invitations`, `/communities/:communityId/invitations/:invitationId` | list / revoke a pending invitation |
| `GET` | `/invitations/:token/preview` | **public** — community name, invited role, email, status; lets an invitee without an account yet see what they're accepting before registering |
| `POST` | `/invitations/:token/accept` | requires authentication; the account's email must match the invitation's; grants membership at the invited role |

---

## 6. Scorer API

Deliberately small. A scorer's device should need nothing else.

| Method | Path | Notes |
|---|---|---|
| `GET` | `/scorer/matches/assigned` | matches assigned to this user, `?status=` |
| `GET` | `/scorer/matches/:id` | full match state including sets and the scoring rules snapshot |
| `POST` | `/scorer/matches/:id/start` | `SCHEDULED`/`READY` → `IN_PROGRESS` |
| `POST` | `/scorer/matches/:id/sets` | start the next set |
| `PATCH` | `/scorer/matches/:id/sets/:setNumber` | `{ homeScore, awayScore, expectedRevision }` |
| `POST` | `/scorer/matches/:id/sets/:setNumber/point` | `{ team: 'HOME' \| 'AWAY', expectedRevision }` — increment by one |
| `POST` | `/scorer/matches/:id/sets/:setNumber/undo` | approximate undo: decrements the leading side in V1; use the set-score PATCH for an exact correction |
| `POST` | `/scorer/matches/:id/sets/:setNumber/complete` | validates the set-win condition |
| `POST` | `/scorer/matches/:id/complete` | usually automatic; explicit endpoint for safety |
| `POST` | `/scorer/matches/:id/walkover` | `{ walkoverAgainstTeamId, reason }` |
| `POST` | `/scorer/matches/:id/retire` | `{ retiredTeamId, reason }` |

**Note on `/sets/:n/point` vs `PATCH /sets/:n`.** The point endpoint is the primary scoring
interaction: one tap, one increment, naturally idempotent under `expectedRevision`. The `PATCH`
endpoint exists for correcting a score to an arbitrary value. Both funnel into the same use case.

**Sets are completed explicitly, matches complete implicitly.** When `completeSet` results in a team
reaching `setsToWin`, the same transaction completes the match. The scorer is never asked whether
the match is over — that is the engine's decision.

---

## 7. Request / Response Conventions

### Success

```json
{
  "data": { },
  "meta": { "requestId": "req_01J...", "timestamp": "2026-09-20T09:15:00Z" }
}
```

### Collection

```json
{
  "data": [ ],
  "meta": {
    "requestId": "req_01J...",
    "pagination": { "page": 1, "pageSize": 50, "total": 128, "totalPages": 3 }
  }
}
```

### Error

```json
{
  "error": {
    "code": "SET_NOT_WON",
    "message": "Set score 21-20 does not satisfy the win-by-2 requirement",
    "details": { "homeScore": 21, "awayScore": 20, "winBy": 2 }
  },
  "meta": { "requestId": "req_01J..." }
}
```

`code` is stable and machine-readable; the frontend branches on it and never on `message`.

### Status Codes

| Code | Use |
|---|---|
| 200 | successful read or action |
| 201 | resource created |
| 200 | successful delete acknowledgement (inside the normal success envelope) |
| 400 | malformed request / schema validation failure |
| 401 | missing or invalid credentials |
| 403 | authenticated but not permitted |
| 404 | not found, or not visible to this caller |
| 409 | state conflict: illegal transition, stale revision, locked configuration, downstream matches played |
| 422 | domain rule violation (e.g. `SET_NOT_WON`, `UNRESOLVED_TIE_BLOCKS_QUALIFICATION`) |
| 429 | rate limited |
| 500 | unexpected |

The 409 / 422 split: **409 means "not now"** (the state forbids it), **422 means "not like that"**
(the payload violates a rule).

### Error Code Catalogue

The exhaustive catalogue and HTTP mapping live in `packages/contracts`. It includes every domain
error code plus transport/application codes for validation, authentication, authorization,
concurrency, scheduling conflicts, rate limiting, and unexpected failures. The build fails if the
domain and contract catalogues drift.

---

## 8. Idempotency & Concurrency

- Scorer mutations accept `expectedRevision`; a mismatch returns `409 STALE_REVISION` **with the
  current match state in `details`**, so the client can resynchronise without a second request.
- Correction and structural endpoints accept an `Idempotency-Key` header; a repeated key within the
  retention window returns the original result rather than re-applying the change.
- All `POST` action endpoints are designed to be safe to retry after a network failure.

---

## 9. Socket.IO Contract

**Deferred after Phase 3.** This section is the planned post-commit realtime contract; the current
API does not start Socket.IO or publish these events. HTTP reads remain authoritative.

Transport: WebSocket, same origin as the API, JWT passed in the connection handshake for admin rooms.

### Client → Server

| Event | Payload | Notes |
|---|---|---|
| `subscribe` | `{ room: "tournament:{id}" \| "category:{id}" \| "match:{id}" }` | authorised on join |
| `unsubscribe` | `{ room }` | |

**There are no data-mutating client events.** Scoring is HTTP-only ([ADR-010](../architecture/decisions.md#adr-010)).

### Server → Client

| Event | Payload |
|---|---|
| `match.ready` | `{ matchId, categoryId, homeTeamId, awayTeamId, courtId, revision }` |
| `match.started` | `{ matchId, categoryId, courtId, startedAt, revision }` |
| `set.updated` | `{ matchId, setNumber, homeScore, awayScore, revision }` |
| `set.completed` | `{ matchId, setNumber, winnerTeamId, homeScore, awayScore, revision }` |
| `match.completed` | `{ matchId, winnerTeamId, resultType, homeSetsWon, awaySetsWon, revision }` |
| `match.corrected` | `{ matchId, revision }` — clients refetch |
| `standings.updated` | `{ categoryId, groupId, computedAt }` — clients refetch the table |
| `bracket.updated` | `{ categoryId, bracketId, affectedSlotIds }` |
| `stage.completed` | `{ categoryId, stageId }` |
| `category.completed` | `{ categoryId, championTeamId }` |

Design note: **small events, some carrying data, some only a signal.** Score events carry their data
because they are frequent and the payload is tiny. Standings and bracket events carry only a signal
because their payloads are large and a refetch hits a cached projection anyway.

### Client Reconciliation Rule

```
on connect / reconnect  -> fetch current state over HTTP, then subscribe
on event                -> if revision <= local: ignore
                           if revision == local + 1: apply
                           if revision >  local + 1: refetch (a gap means a missed event)
```

---

## 10. Rate Limiting & Security

| Surface | Limit |
|---|---|
| `/auth/login` | 5 per minute per IP, with exponential backoff |
| `/public/**` | 120 per minute per IP |
| `/scorer/**` | 300 per minute per user (rapid point entry is normal) |
| `/admin/**` | 120 per minute per user |

Also applied: CORS restricted to known frontend origins; `helmet` security headers; body size limits;
argon2id password hashing; access tokens short-lived with refresh tokens in httpOnly, SameSite=Strict
cookies; every request tagged with a `requestId` that is echoed into responses and the audit log.

---

## 11. What Is Explicitly Not in V1

- Public write endpoints of any kind (no self-registration)
- Webhooks or outbound integrations
- File upload (player photos, club logos)
- CSV / PDF export
- A GraphQL surface
- Public API keys or third-party access
