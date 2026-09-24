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

## Current architecture

The npm workspace contains `@tournament/domain`, `@tournament/contracts`, `@tournament/database`,
`@tournament/api`, and `@tournament/web`. Domain remains dependency-free; contracts depends only on
Zod at runtime; database owns schema, migrations, row mapping, configuration versions, refresh
sessions, and idempotency records. The Express API owns authentication, RBAC, application
transactions, use-case orchestration, DTO mapping, and the `/api/v1` public/admin/scorer surfaces.
The API also owns one colocated Socket.IO server. It authenticates optional access tokens with the
same JWT/user checks as HTTP, authorizes tournament/category/match room subscriptions from persisted
ownership and publication state, and emits small revision-aware invalidations only after successful
application transactions. PostgreSQL and HTTP remain authoritative; socket publication failures do
not fail committed HTTP requests. The Next.js App Router frontend depends on contracts, HTTP, and
the shared realtime wire schemas. It provides responsive public,
admin, and scorer shells, a contract-validating API client, in-memory access-token handling,
refresh-cookie session recovery through a same-origin proxy, and reusable shadcn-style UI states.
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
and loading/empty/error states. The workspace currently has 854 passing tests (537 domain, 247
contracts, 10 database, 11 API, 49 web); full typecheck, lint,
production build, frontend runtime smoke, and runtime dependency-audit checkpoints pass.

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

## Next phase

The planned Phase 0–8 application scope is complete. Further work should focus on production
hardening and deployment. MatchEvent history, exact undo, offline scoring, Redis-backed horizontal
realtime scaling, payments, and deployment automation remain outside the current scope.
