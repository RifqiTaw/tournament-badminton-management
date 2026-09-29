# Current Status

## Completed

- Phase 0: architecture and domain documentation
- Phase 1/1.5: pure tournament domain engine and documentation corrections
- Phase 2A: Zod API contracts
- Phase 2B: PostgreSQL 17/Drizzle persistence foundation
- Phase 3: application use cases and Express REST API
- Phase 4: Next.js frontend foundation
- Phase 5: admin tournament management
- Phase 6: HTTP scorer workflow
- Phase 7: public tournament experience
- Phase 8: realtime delivery
- Phase 9: E2E lifecycle proof, realtime/concurrency/failure hardening, security and
  operational hardening
- Phase 10: multi-community (multi-tenant) migration — `Community` as the tenant
  boundary, per-community membership and invitations, tenant-scoped authorization,
  scorer assignment decoupled from any global role, realtime tenant isolation, the
  frontend community/registration/invitation experience, and a verified fresh-and-
  existing-data database migration path
- Phase 11 (V1): global player directory — `Player` is a global master identity
  (no community owns it); `Club` master data independent of `Community`;
  `PlayerAffiliation` history; `PlayerStewardship` gating shared-identity edits;
  `CommunityPlayerProfile` for community-private data; event-time snapshots on
  registrations and team members so history never follows later master changes;
  `/admin/players` directory tabs and a directory-backed registration picker with
  quick-create. Migrations `0007` (expand) + `0008` (idempotent backfill); the contract
  migration that drops legacy `players` private columns is still pending.

## Current architecture

The npm workspace contains `@tournament/domain`, `@tournament/contracts`, `@tournament/database`,
`@tournament/api`, and `@tournament/web`. Domain remains dependency-free; contracts depends only on
Zod at runtime; database owns schema, migrations, row mapping, configuration versions, refresh
sessions, and idempotency records. The Express API owns authentication, tenant-scoped authorization,
application transactions, use-case orchestration, DTO mapping, and the `/api/v1`
public/admin/scorer/communities/invitations surfaces.

**Multi-community tenancy (Phase 10).** `Community` is now the tenant boundary; a `Tournament`
belongs to exactly one, and everything beneath a tournament derives its community transitively
through it. Players are deliberately *outside* the tenant graph since Phase 11: a player is a global
directory identity, `players.community_id` is provenance only, and access is governed by
stewardship and per-community private profiles (see
[database-design.md](../database/database-design.md) §3.4). A `User` is identity only and
carries no role of its own: authority is granted per community via `CommunityMembership`
(`OWNER`/`ADMIN`/`MEMBER`), and the same user can hold different roles in different communities.
Scoring authority is separate again — a `ScorerAssignment` (per tournament/category/court) or
`OWNER`/`ADMIN` in the match's community — independent of any global concept of "scorer." Every
protected operation resolves resource → tournament → community → the caller's membership → required
role, fresh, on every request (`apps/api/src/application/tenant-access.ts`); a client-supplied
`communityId` (creating a tournament or player) is verified against the caller's own membership
before being trusted, never taken at face value. Registration is public self-service
(`POST /auth/register`, identity only); creating a community atomically grants the creator `OWNER`;
there is no "first admin" bootstrap and no global user-creation endpoint. See
[architecture.md §6 "Multi-Community Tenancy"](../architecture/architecture.md) and
[api-design.md §5.10](../api/api-design.md) for the full model.

The API also owns one colocated Socket.IO server. It authenticates optional access tokens with the
same JWT/user checks as HTTP, authorizes tournament/category/match room subscriptions from persisted
ownership and publication state, and emits small revision-aware invalidations only after successful
application transactions. PostgreSQL and HTTP remain authoritative; socket publication failures do
not fail committed HTTP requests, a guarantee now enforced at the context boundary
(`withSafeRealtimePublisher`) rather than left to each publisher implementation. `server.ts` attaches
Express to the shared `http.Server` before Socket.IO calls `.attach()` on it, so engine.io correctly
captures Express as its fallback handler for non-socket paths instead of running as an independent,
colliding listener (Phase 9 finding: the previous construction order produced a real
`ERR_HTTP_HEADERS_SENT` crash on every socket handshake, caught only by a real browser client). A
process-level `uncaughtException`/`unhandledRejection` handler keeps the API process alive through
transport-layer faults instead of letting one bad request take down every in-flight request with it.

The Next.js App Router frontend depends on contracts, HTTP, and
the shared realtime wire schemas. It provides responsive public,
admin, and scorer shells, a contract-validating API client, in-memory access-token handling,
refresh-cookie session recovery through a same-origin proxy, and reusable shadcn-style UI states. A
new authenticated community area (`/register`, `/communities`, `/communities/:id`,
`/invitations/:token`) covers self-registration, creating/switching communities, member role
management, and the invite-by-email/one-time-link/accept flow — the existing flat `/admin/...` URL
structure is unchanged; every admin list/create call instead threads the current community's id
automatically from client-side auth state (`auth-provider.tsx`), and the admin area redirects to
`/communities` if the signed-in user has no `OWNER`/`ADMIN` community yet.
The admin application now provides vertical workflows for tournament lifecycle, category and rules
configuration, players, registrations, teams, group draws, stage activation, fixtures, courts,
match scheduling and scorer assignment, standings, tie-break decisions, qualification, and knockout
brackets. Every read and mutation uses the centralized contract-validating HTTP client; React does
not calculate tournament outcomes. The scorer application now provides assigned-match discovery,
mobile-first match control and scoring, exact score correction, explicitly approximate V1 undo,
walkover and retirement reporting, terminal result display, duplicate-submit prevention, and
revision-conflict recovery. Scorer read models include tournament, category, court, and participant
display context without coupling database rows to API DTOs. The public application is now a
server-rendered, unauthenticated experience covering tournament discovery and detail, categories,
participants, stages, groups and fixtures, API-computed standings and unresolved ties, schedules,
results and set scores, and responsive knockout brackets with byes, progression references,
third-place sections, and champions. It uses the centralized contract-validating HTTP client and
joins only published display projections; no competition rules are reproduced in React. One
centralized browser socket reference-counts subscriptions, reconnects with the current access token,
re-subscribes after connection loss, ignores stale match revisions, and triggers authoritative HTTP
refetches for admin, scorer, and public screens.

## Validation

All migrations recreate the database from empty. Database constraint/round-trip tests and API
integration tests cover authentication/refresh rotation, RBAC, registration-to-team materialization,
draw persistence, optimistic scoring conflicts, live-team locking, idempotent retries, and knockout
propagation. Frontend tests cover response validation, authentication boundaries, public access,
responsive shells, tournament creation and lifecycle locks, configuration editing and locked
overrides, registration/team materialization, draw preview and stage activation, API conflict
rendering, unresolved tie decisions, bracket/champion rendering, and the complete HTTP scorer
workflow including stale revisions, duplicate submissions, terminal outcomes, and connection
failures. Realtime tests cover contract validation, anonymous/public and protected room access,
invalid authentication, room isolation, post-commit publication, rollback suppression, revision
payloads, subscription cleanup, token changes, reconnect re-subscription, and stale-event filtering.
Public frontend tests cover discovery, detail, category navigation, groups, standings,
unresolved ties, fixtures/results, walkovers, retirements, brackets, byes, third place, champions,
and loading/empty/error states. A focused API concurrency/failure suite proves, against the real
database under real concurrent requests, that: a race between two identical point submissions
serializes to exactly one winner; two matches cannot start on the same court at once; a team cannot
start two live matches at once; two identical idempotent mutations in flight together yield one
committed effect and a `429` for the racer, not a duplicate; a scorer outside their assignment is
rejected with the match left untouched; an illegal lifecycle command is rejected with the match left
untouched; and match state commits as authoritative even when realtime publication itself fails.

A `describe('tenant isolation (MC-10)', ...)` block in the API integration suite proves the
multi-community boundary directly against the real database with two independent communities: a
community-A admin is denied (403, distinguished from a genuine 404 on a nonexistent id) reading or
mutating community B's tournament, categories, and players; the same user holding `ADMIN` in
community A and `MEMBER` in community B can create a tournament in A but not B (role is per-
community, never global); a plain `MEMBER` is denied admin actions on their own community's
tournament; a scorer assignment for a target user who is not a member of that community is rejected;
a scorer assignment scoped to one community's tournament does not grant access to a match in
another; and a full invite → public preview → wrong-email-rejected → register-and-accept → replay-
rejected lifecycle ends with the correct membership role. A companion unit test in the realtime suite
proves the same boundary at the Socket.IO layer: a community's `ADMIN` cannot subscribe to a private
(unpublished) tournament room belonging to a different community.

The workspace currently has 886 passing tests (537 domain, 253 contracts, 10 database, 30 API, 50
web, 6 Playwright E2E); full typecheck, lint, production build, frontend runtime smoke, and runtime
dependency-audit checkpoints pass.

A Playwright E2E suite (`apps/e2e`, its own workspace package) exercises the real Admin, Scorer,
Public, and Communities applications against the real API and a dedicated `tournament_e2e` database
— no mocked boundaries, and no seeded accounts of any kind: every identity registers itself through
the real `/auth/register` endpoint, exactly like a real signup, matching the Phase 10 tenancy model
(there is no admin-creates-a-user path any more to seed through). `community-lifecycle.spec.ts` (5
tests, run serially) drives the full multi-community lifecycle: User A registers, creates Community
A, and builds a two-group tournament through the group draw (the preserved Phase 9 golden path); User
B is invited and joins as `ADMIN` through the real one-time invite link, registering fresh rather than
signing in to an existing account; User C is invited, joins as `MEMBER`, is assigned to score, and
plays the tournament to a decided champion, observed live with no manual reload by both Admin and an
anonymous Public viewer; and an unrelated User D creates Community B and the suite proves it is
invisible from Community A's admin workspace (and vice versa). `realtime-reconnect.spec.ts` (1 test)
proves Socket.IO disconnect/reconnect recovery — a scorer's client goes offline, the match is resolved
elsewhere over plain HTTP while it is disconnected, and reconnecting recovers the authoritative result
with no manual reload — under the same self-registration model.

All 6 tests now pass under the real `npx playwright test` CLI runner (previously documented as
hanging indefinitely in this sandbox; that no longer reproduces — plausibly it was related to one of
the bugs below rather than the sandbox itself, though the original hang was never conclusively root-
caused, so treat this as "currently resolved," not "explained"). Getting here surfaced three genuine,
previously-undiscovered bugs, all now fixed:

- **`GET /admin/matches` 400'd when called with only a `stageId`** (no `tournamentId`/`categoryId`):
  the admin stages workspace calls it exactly that way to load a stage's fixtures, so every group-
  stage activation silently failed to render its generated groups/fixtures — the data was correct
  (the server-side draw ran fine), only this one read path's tenant-resolution fallback was
  incomplete. Fixed by resolving tenant through whichever of `tournamentId`/`categoryId`/`stageId`/
  `groupId`/`courtId` is actually present, in that specificity order (`apps/api/src/routes/v1/admin.ts`).
- **A Playwright/Postgres startup ordering bug**: `config.webServer` must report healthy before
  Playwright's own `globalSetup` ever runs (confirmed against the installed Playwright's task-list
  construction, not assumed) — but the API's `/health` does a real query against the dedicated E2E
  database, and only `globalSetup` used to create and migrate it. On a first run against a database
  that does not exist yet, the webServer could never become healthy in time for `globalSetup` to ever
  run and create it: a structural chicken-and-egg bug, not a flaky timing issue. Fixed by moving
  database creation/migration into a `pretest:e2e` npm script that runs before Playwright starts at
  all (`apps/e2e/prepare-database.ts`); `globalSetup` still repeats it harmlessly for anyone invoking
  the CLI directly.
- **The `/auth/register` rate limit (5/60s, shared with `/login`'s anti-brute-force posture) was too
  strict for its own threat model**: registration has no credential-guessing risk to defend against,
  and a shared IP (an office, a classroom, a family, or a single-worker E2E suite) legitimately
  registering several accounts in one sitting is a realistic, non-adversarial pattern the login-
  strength limit wrongly blocked. Raised to 20/60s specifically for `/register`, independent of
  `/login`'s limit (`apps/api/src/routes/v1/auth.ts`).

Two purely test-side timing assumptions were also loosened after tracing the real network activity
to confirm the underlying data was already correct in both cases (not a second copy of the bugs
above): the post-activation "Groups"/"Generated fixtures" heading assertions now allow 20s instead of
10s (a freshly-started production server's first few requests have no JIT warmup yet), and the
offline-socket "Live disconnected" assertion now allows 50s instead of 15s (a silently black-holed
connection, as opposed to an explicit close, falls back to Socket.IO's ping/pong heartbeat to notice —
up to `pingInterval + pingTimeout`, 45s at the unconfigured library defaults).

## Known technical debt

- MatchEvent and exact undo-last-point remain intentionally deferred.
- The V1 undo endpoint is intentionally approximate: without point history it decrements the leading
  side; exact correction remains available through the set-score PATCH endpoint.
- Realtime delivery is intentionally single-instance for V1. Horizontal API scaling will require a
  Socket.IO adapter such as Redis; no adapter or replay log is included yet.
- V1 has no team-member replacement endpoint after a registration materializes a team. Admins can
  create singles/pairs through registration and edit team metadata, but cannot rewrite membership.
- The base/admin match detail contract still does not include tournament or participant display
  projections. The scorer-specific read model now supplies that context; admin screens still carry
  tournament context from their match list where needed.
- Local port 5434 may conflict with another PostgreSQL project; use the documented `DATABASE_URL`
  override without changing the committed Compose mapping.
- Runtime dependency audit is clean. The full audit still reports development-only advisories in
  the older Vitest/Drizzle Kit toolchain; available automatic fixes are breaking major upgrades.
- Every timestamp column read through Drizzle comes back in Postgres's own text form, not ISO-8601,
  regardless of what format the app wrote — Postgres stores a timestamp, not the original string. A
  driver-level fix (a custom `postgres` wire parser for the timestamp/timestamptz OIDs) was tried and
  did not take effect for queries issued through Drizzle specifically, for reasons not fully traced
  given the time available; each DTO that echoes a timestamp column now normalises it explicitly via
  `toIsoString`/`toIsoStringOrNull` (`apps/api/src/application/context.ts`). This is correct but is
  call-site discipline, not a structural guarantee — a new DTO that echoes a raw timestamp column
  without going through these helpers will silently reintroduce the bug, and nothing enforces that at
  compile time. Revisiting the driver-level fix, or adding a lint rule/contract test that catches a
  raw `row.someTimestamp` reaching a response, would close that gap properly.
- Radix Tabs keeps every admin category tab mounted (hidden, not unmounted), and four of them now
  independently subscribe to the same category's realtime channel (Phase 9 fix, see below) — so one
  category-scoped mutation can trigger several simultaneous refetches from a single open admin
  session. The admin rate limit was raised from 120 to 300 req/min to accommodate this legitimate
  traffic; the more precise fix (only subscribing from the active tab) was not implemented given the
  time available.
- V1 membership permissions are intentionally minimal: `OWNER` can set any role (subject to a
  last-owner guard), `ADMIN` can move a member between `ADMIN`/`MEMBER` but never touch `OWNER`;
  there is no finer-grained per-resource community permission model, ownership transfer flow, or
  multi-owner-by-default convention beyond what community creation and this role update allow.
  Deliberately not overbuilt (see MC-5's explicit scope).
- The admin-shell navigation still links to a bare `/admin/courts`, which has never been a real route
  (courts are only reachable nested under a tournament, `/admin/tournaments/:id/courts`) — a pre-
  existing dead link (predates Phase 10), harmless (a 404'd background prefetch, not a broken click
  target reachable by a user), not fixed here as it's unrelated to this migration.
- `players.communityId` is fixed at creation with no admin-facing "move to another community" path;
  this is intentional (a cross-tenant move is exactly the kind of operation the tenant model exists to
  prevent by default) but would need a deliberate, audited transfer operation if a real need for it
  ever emerges.
- No platform-level super-admin surface exists (deliberately, per MC's explicit scope) — an operator
  with a genuine cross-community operational need (e.g. support access) has no path today other than
  direct database access.

## Phase 9 fixes

Two genuine, previously-invisible bugs were found and fixed by building and running real E2E
scenarios — both were invisible to the existing suite because frontend tests mock the API boundary
and backend tests never validate responses against the frontend's Zod contracts:

- **Timestamp/ISO-8601 contract mismatch**: every `user`/`tournament`/`match`/`registration`/`stage`/
  `standings`/`team` timestamp field failed the frontend's `isoDateTimeSchema` validation the moment
  it was read fresh from the database — including the login response's `user.createdAt`, meaning
  every login through the real UI failed. Fixed by normalising at each DTO boundary (see technical
  debt above for the residual risk).
- **Socket.IO/Express construction-order bug**: `server.ts` called `createRealtimeServer(httpServer,
  ...)` before attaching Express, so engine.io's `attach()` captured zero fallback listeners and
  Express was subsequently attached as a fully independent, colliding listener. Every request to
  Socket.IO's own path (including the initial handshake) was handled by both, the second write
  throwing `ERR_HTTP_HEADERS_SENT` — an uncaught exception that killed the whole process (every
  in-flight HTTP request with it) until the new global exception handler was added, and produced
  inconsistent handshake responses (200 or 404, depending on a write-order race) before that. Fixed
  by reordering construction: `createRealtimeServer` now returns an unattached `Server`, Express is
  attached to the shared `http.Server` first, and `io.attach(httpServer)` runs last.

Also from Phase 9: `COOKIE_SECURE` now fails config validation at startup if `NODE_ENV=production`
without it explicitly set to `true`, so the refresh cookie can no longer silently ship without
`Secure` in production.

## Next phase

The planned Phase 0–10 application scope, including the multi-community migration, is complete: no
global `ADMIN`/`SCORER` role remains anywhere in the system, public spectators need no account,
cross-community access is impossible through nested resource ids (proved directly, not just assumed,
in both the API integration suite and at the Socket.IO layer), the existing tournament engine and its
test suite are completely untouched, the database migrates cleanly both from empty and from existing
single-tenant data, and one user genuinely holds different roles in different communities in the E2E
proof. Further work should focus on production deployment (Phase 11): decide whether to pursue the
driver-level timestamp fix or add a compile-time/contract-test guard for it, consider the admin
tab-subscription fix if request volume becomes a real concern in production, and decide on the V1
membership-permission and dead-nav-link items above if they turn out to matter in practice.
MatchEvent history, exact undo, offline scoring, Redis-backed horizontal realtime scaling, payments,
community billing, organization hierarchies, and deployment automation remain outside the current
scope.
