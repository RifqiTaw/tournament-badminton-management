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
- Phase 12.1: per-round knockout scoring overrides — a category's knockout configuration
  may now carry `roundOverrides`, keyed by the structural `roundNumber` (never a display
  label), each overriding any subset of `bestOf`/`pointsToWin`/`winBy`/`maxPoints` on top
  of the category's default `scoring`. Effective rules resolve as category default →
  round override → match snapshot, exactly as before (ADR-004): `generateBracket` freezes
  the resolved rules onto each match's `scoringRulesSnapshot` at creation, and
  `recomputeBracket` never touches that field, so a later recompute cannot disturb rules
  already frozen onto existing matches. No new migration: `roundOverrides` lives inside
  the existing `tournament_configurations.knockout` JSONB column. Admin configuration
  editor gained a per-round override list; the bracket view flags rounds with an active
  override. Competition Mode, TEAM rosters, and Relay scoring are explicitly out of scope
  for this phase (see Phase 11.0 investigation notes).
- Phase 12.2: category competition mode — every category now carries `competitionMode`
  (`INDIVIDUAL` | `TEAM`, migration `0012`, default `INDIVIDUAL`). Existing categories and
  every TMS-synced category stay `INDIVIDUAL` (TMS has no concept of this). `TEAM` can be
  chosen at category creation; group draw and knockout bracket generation refuse it with a
  clear Indonesian message before doing any work (the group `draw` helper, `bracketPlan`).
  At this point TEAM registration was also refused — Phase 12.3 (below) replaced that
  refusal with the real squad-registration flow; draw/bracket/scoring stay refused.
- Phase 12.3: TEAM roster and registration — a TEAM category's squads register through a
  new, separate flow that reuses `teams` as the competing unit, parallel to (never mixed
  with) INDIVIDUAL's pair-based `registrations`/`team_members`. New `team_roster_members`
  table (migration `0013`) and `tournament_categories.roster_size` column (same migration;
  configurable per category, enforced by a DB check that every TEAM category has one and
  every INDIVIDUAL category doesn't). Creating a squad *is* its registration — there is no
  separate pending/confirm step, since a squad is named on its own rather than derived from
  its players: `POST /admin/categories/:id/teams` creates the team and its roster
  atomically (validating the exact configured roster size, no duplicate players within the
  category, and the category's `maxTeams` capacity); `PUT /admin/teams/:id/roster` replaces
  a squad's full player list. Both reuse the Global Player Directory (`captureSnapshots`)
  exactly as INDIVIDUAL registration does, so directory privacy rules and cross-community
  participation are unchanged. `AdminTeam`/`Team` gained a `roster` field (null for
  INDIVIDUAL, populated for TEAM; `members` stays exactly as before, now simply empty for
  TEAM teams). Admin UI: the category creation dialog gained a roster-size field; the
  category's "Pendaftaran & tim" tab switches entirely to a squad-registration form and
  squad list for TEAM categories, reusing the existing player-directory picker. Draw,
  bracket, and scoring remain refused for TEAM until Phase 12.4; no lineup/relay logic
  exists yet.
- Phase 12.5: TEAM NORMAL domain and database — a TEAM NORMAL fixture is now a parent
  **tie** (`matches.kind = 'TIE'`) that occupies the group fixture or bracket slot, plus
  one **rubber** per configured rubber (`kind = 'RUBBER'`, `parent_match_id` → the tie)
  that is an ordinary match scored by the unchanged engine. Migration `0014`: `match_kind`
  and `team_match_format` enums; `tournament_categories.team_match_format` (required iff
  TEAM, existing TEAM categories backfilled to NORMAL) and `tie_rubbers` (odd-length
  `[{ discipline }]`, set at creation or before the draw); on `matches`, `kind`,
  `parent_match_id` (cascade), `rubber_number`, `rubber_discipline`, `home/away_lineup`,
  `home/away_rubbers_won`. `chk_matches_structure` now gives rubbers no group or bracket
  linkage, so every existing group/bracket query — standings, bracket view, recompute,
  champion — sees ties only, with no query rewritten. `uniq_court_in_progress` ignores
  live ties (only the rubber on court occupies it). Pure domain module `team-tie`:
  `validateTieRubbers` (odd), `computeTieOutcome` (strict majority; flags an unresolvable
  tie), `validateLineup`, `overlappingPlayers`, `tieAsStandingsMatch`. Behaviour: rubbers
  inherit the tie's squads, court and scorer; a lineup (`PUT /admin/matches/:id/lineup`)
  must fit the rubber's discipline and the squad's registered roster, and is required to
  start; a player may play several rubbers but never two live ones; the tie goes
  IN_PROGRESS with its first rubber and completes exactly once, the first time a squad
  holds a majority — only then is the bracket advanced, and its unstarted rubbers are
  cancelled as dead (one already on court may finish; it updates the tally, never the
  winner). Ties accept only walkover/cancel directly (which cancel their open rubbers);
  scheduling, auto-scheduling and fixture listings are parent-only (`?parentMatchId=`
  lists a tie's rubbers); scorers' assigned lists show rubbers, never ties; withdrawal
  forfeits ties, not rubbers. Rosters lock once any stage is under way. Tie before rubber
  is the lock order on every path. **Standings audit:** a tie's win/loss/match points come
  from the tie; its set and point metrics are the games and rally points actually played
  in its completed rubbers (so SET_DIFFERENCE reads as game difference for a TEAM table),
  rubber wins are stored separately (`*_rubbers_won`) and never in `*_sets_won`, and a tie
  walkover credits the win only (no synthetic games). There is no rubber-difference
  tie-breaker yet. Correcting or reopening a rubber of a decided tie, and correcting or
  reopening a tie, are refused in V1. RELAY categories stay refused at draw and bracket
  generation. No admin/scorer UI for ties or lineups yet (Phase 12.6).
- Phase 12.6: TEAM NORMAL admin, scorer and public UI — no migration, no scoring-engine
  change. Shared display rules live in `lib/team-tie.ts`: a tie's score is always rubbers won
  (`scoreOf`/`showsScore`), never games, so no list, card or bracket shows a misleading 0–0.
  **Admin:** a tie's page shows "Skor partai" and a rubber list (status, players, games,
  winner, link to the rubber) instead of the games table; each unstarted rubber has a lineup
  form that offers only that squad's registered roster (no duplicate within a side) and calls
  `PUT /admin/matches/:id/lineup`; a rubber's page shows its tie (link back, tie score) and its
  lineup, and drops its own schedule card (the API refuses it — the tie owns time and court);
  match list, stage fixtures and the bracket card show "skor partai" for ties. **Scorer:** the
  assigned list shows rubbers under their tie with its score, lineup and unplayed state; the
  scoring screen is the existing one plus a tie panel, with Mulai disabled until both lineups
  are set. **Public:** list/bracket/group cards and a new tie page (partai score, "tim yang
  lebih dulu menang N partai", each rubber with players, live game score and a link) and a
  rubber page with a tie banner; squads list their roster. **Dead rubbers:** a rubber cancelled
  because its tie was decided reads "Tidak dimainkan" (with why), not "Dibatalkan", and shows
  no 0–0 result; one still on court says it no longer changes the winner; a walkover tie says
  its rubbers went unplayed because of the walkover. **Only two small API additions** (both
  confirmed gaps): scorers cannot read rosters or the parent tie, so `ScorerMatchContext` gained
  nullable `tie` (round label, status, rubbers won) and `lineup` (player names from the roster
  snapshot); and a tie's `scheduledAt` now cascades to its rubbers like its court already did.
  **Realtime:** a tie moves only when its result does while its rubbers change all match long,
  so tie and rubber pages (admin and public) subscribe to the category and refetch on any event
  instead of one match's revision; a scorer's rubber screen also joins its tie's room when
  allowed (non-admin scorers can only join MATCH rooms). Reconnect refetch is the existing
  hook's. A public tie page refetches 5+N resources and the public API allows 120 requests a
  minute per IP — and every public page load reaches it from the web server's one address — so
  `RealtimeRefreshBoundary` gained an optional leading-and-trailing `throttleMs` (default 0, so
  INDIVIDUAL pages are untouched), set to 4s on TEAM pages. The new Playwright spec
  (`team-normal-tie.spec.ts`) seeds through the API, then drives admin lineup, scorer scoring
  and public live updates through the Indonesian UI (the older `community-lifecycle` and
  `realtime-reconnect` specs were brought up to date in Phase 12.6.1). Known limit: the public
  API's per-IP budget is shared by all visitors of the web app — see Phase 12.6.1.
- Phase 12.6.1: regression and public-API hardening — no migration, no production label
  changed. **Tests/lint:** the two stale web tests were test-side only (the public shell now has
  several "Masuk" links, so the test checks every one points to `/login`; the TMS dialog's status
  text and an Indonesian error message were matched loosely/incorrectly) and the four ESLint errors
  were unused imports (`CourtLines` import, `Globe`/`Link`, `DropdownMenuSeparator`). **E2E:**
  `helpers.ts`, `community-lifecycle.spec.ts` and `realtime-reconnect.spec.ts` now use the
  Indonesian UI exactly as users read it (a category starts without a format, so the specs pick
  "Fase grup + sistem gugur" first; the scorer picker is selected by role because its wrapping
  `<label>` also contains the option text; the standings heading by role because "Kualifikasi" is
  also a column header); `actionTimeout` is 15s. **Rate-limit audit:** every `rateLimit` keys on
  `request.ip`, and the API never set Express `trust proxy`, so behind any proxy every visitor was
  the proxy's address. The web app's Next.js rewrite forwards only an `X-Forwarded-For` the caller
  already sent (it does not append the browser's address), server-component fetches forwarded
  nothing, and Next does not expose the socket address to server components — so in a direct
  deployment (browser → Next → API) the visitor's address is simply not knowable to the web server,
  and all server-rendered public traffic shares one bucket (120/min). **Fix (opt-in, nothing
  trusted by default):** API `TRUST_PROXY` accepts a hop count (1–10) or a comma-separated list of
  proxy addresses/CIDRs/keywords such as `loopback`; `true` is refused because it would trust any
  caller. Express then counts trusted hops from the right, so a spoofed leftmost
  `X-Forwarded-For` entry cannot change the key. Web `FORWARD_CLIENT_IP=true` makes server-side API
  calls pass on the incoming `X-Forwarded-For`; turn it on only behind an edge proxy that
  overwrites that header. Deployment guidance: edge proxy → Next → API means web forwarding on and
  `TRUST_PROXY=2` (edge + Next), or `1` if the browser reaches the API only through the edge; with
  no edge proxy leave both unset (the shared bucket is a known limit, see risks). Covered by
  config tests (3), API integration tests (2: spoofed header ignored when untrusted, honoured at
  the configured hop) and web tests (3). **TEAM NORMAL load:** measured with the public API's own
  `ratelimit-remaining` header — the whole tie (lineups, three rubbers, decision) leaves about 37
  of 120 requests used (119 before the viewer, 82 after), thanks to the 4s `throttleMs`; the spec
  asserts at least 30 remain. A Next streaming quirk renders content twice transiently (hidden
  segments), so viewer locators in that spec are scoped to `getByRole('main')`. **Validation:**
  API 84/84, web 106/106 (one `admin-matches` timing flake seen once under load, green on
  re-runs), web lint/typecheck/build and API/E2E typecheck/lint clean, Playwright 8/8
  (lifecycle 5, reconnect 1, TEAM NORMAL 2). Environment note: the project's Postgres container
  does not restart after a machine reboot; `docker start
  tournament-badminton-management-postgres-1` brings it back.

- Phase 12.7: TEAM RELAY domain and persistence. A relay is one fixture (`matches.kind =
  'SINGLE'` in a TEAM/RELAY category), with cumulative doubles segments in `relay_segments`;
  it creates neither child RUBBER matches nor MatchSets. The new pure `relay` module validates
  positive strictly increasing configurable checkpoints, squad rosters, distinct doubles
  lineups, cumulative score continuity, and terminal results. Either side reaching the current
  checkpoint closes that segment; `START_SEGMENT` supplies valid lineups for both sides before
  another point is accepted. The final checkpoint alone decides a normal winner. Reusing a
  roster player in later segments is allowed; roster size and segment count are not fixed.
  **Correction policy:** only the latest segment can be corrected, bounded below by the
  previous segment's cumulative endpoint. It may reopen that segment or a normally completed
  final result, but cannot rewrite a segment after later play has started. Walkover is pre-play
  and creates no synthetic score; retirement preserves cumulative scores, including between
  segments; cancellation and forfeit results reject further scoring/correction.
  **Migration `0015_team_relay`:** nullable `tournament_categories.relay_checkpoints` (draft
  categories can remain unconfigured), immutable per-match checkpoints in `relay_states`, and
  numbered `relay_segments` with doubles lineups and cumulative endpoints. Includes generated
  Drizzle snapshot/journal, FK/cascade/uniqueness/range/lineup checks and hand-written SQL
  predicates/triggers rejecting non-relay state owners and MatchSets in RELAY categories.
  Domain validation owns cross-segment continuity and roster eligibility; all segment writes
  must use the aggregate persistence path. `loadRelay` reads under the match's shared lock;
  `writeRelay` locks the match first, checks its expected revision, validates against registered
  squad rosters, and atomically commits segments plus match result/timestamps and one revision
  increment. No independent segment revision exists. Category checkpoint edits do not change
  existing snapshots. Standalone Zod configuration/segment/state/resource schemas preserve
  existing category and match wire responses until Phase 12.8 integration.
  **Validation:** domain 581/581, contracts 299/299, database 24/24 (23 package tests plus the
  separate migration test), including 26 new relay tests. Typecheck, lint and builds pass for
  all three packages. The migration test creates an empty temporary database, migrates through
  0014, seeds existing INDIVIDUAL/TEAM NORMAL categories and a match/set, applies 0015, and
  proves existing rows survive; a second migrator invocation is harmless. Concurrent writes
  with the same match revision yield exactly one successful commit. Unrelated repository-wide
  `git diff --check` finding: pre-existing trailing whitespace in
  `apps/web/src/components/auth/account-menu.tsx:38`, left untouched. No API endpoints, draw
  activation, UI, realtime, deployment, or existing scoring-engine changes in this phase.

- Phase 12.8: TEAM RELAY API, UI and E2E integration. Admins configure strictly increasing
  checkpoints and create group/knockout fixtures with immutable relay snapshots, including future
  bracket slots. Each relay remains one SINGLE fixture, with no rubbers or MatchSets. Shared admin,
  scorer and public projections expose cumulative points, checkpoint/segment progress, roster
  lineups, status and winner; public refresh reuses the category throttle and reconnect/refetch path.
  Admin/scorer relay commands use the existing pure engine, mandatory expected revisions, match
  row locks, roster eligibility, tenant/assignment authorization and live team/court locks. Result,
  segment persistence, audit, snapshot invalidation and bracket advancement commit atomically;
  Socket.IO invalidations publish after commit, including the downstream fixture.
  Relay standings count actual cumulative points once, without synthetic games; walkovers have
  zero played points. Group qualification and knockout advancement consume the same match winner.
  **Correction policy:** only the latest segment can change before completion, with an audit reason.
  All terminal relay results are locked at the API boundary, including normally completed results;
  the old MatchSet correction/reopen endpoints reject relay matches. This deliberately restricts
  the pure engine's ability to reopen a final segment, protecting qualification and bracket history.
  Generic bracket recompute and post-generation slot edits are refused for RELAY; manual
  seeding remains available before generation. This prevents unlocked legacy writes from racing
  atomic winner advancement.
  **Operational limit:** squad withdrawal with outstanding relay matches requires settling those
  fixtures individually through walkover/retirement first; the legacy bulk walkover path is refused.
  **Migrations:** none added; uses Phase 12.7 migration 0015 and composable aggregate persistence.
  **Validation:** domain 584/584, contracts 301/301, database 24/24 (including migration
  preservation), API 89/89, web 113/113. Workspace typecheck/lint and all affected package
  builds pass. All nine Playwright scenarios pass, including individual lifecycle, reconnect,
  TEAM NORMAL and the RELAY admin setup/draw/lineup/scorer/public/winner-advancement flow.
  The new browser test reuses the owner session for its scorer context to avoid exhausting the
  existing login rate limit across the combined suite. A final focused API test also verifies
  that legacy bracket recompute cannot rewrite relay advancement.
  The Windows Playwright process stalled during cleanup after reporting all nine tests OK;
  it was interrupted, so there is no clean combined-run exit status. Test assertions all passed.
  Existing unrelated trailing whitespace in auth/account-menu.tsx:38 remains untouched.
  No deployment or Phase 12.9 work.

- Phase S1: reusable scheduling validator and safe scheduling writes — no migration. New
  workspace package **`@tournament/scheduler`** (`packages/scheduler`, zero runtime dependencies,
  lint-forbidden from importing any workspace package, no `Date`/`process`/`Math.random`): a
  generic model (resources, participants, items with half-open `[start, end)` intervals,
  dependencies, locks) and two pure functions, `validateSchedule` and `validateScheduleChange`,
  returning typed, stably ordered violations (resource/participant overlap, participant rest,
  dependency order, dependency on an unscheduled item, cycles, unknown/unavailable resources,
  locked-item changes, invalid input) plus advisories for items whose participants are not known
  yet (`participantCoverage: 'PARTIAL'`). Instants must carry an explicit offset and are parsed
  without `Date`, so the host timezone cannot leak in. Change validation reports only what the
  change is responsible for, so pre-existing problems never block unrelated edits. See
  [ADR-023](../architecture/decisions.md#adr-023) and the package README.
  **Adapter** (`apps/api/src/application/tournament-schedule.ts`): maps open non-rubber fixtures to
  items, courts to resources, **players** (from `team_members` and TEAM `team_roster_members`, a
  team with no recorded players falling back to the team itself) to participants, open knockout
  feeders to participant-carrying dependencies, IN_PROGRESS to locked. A TEAM tie reserves its court
  and whole squad roster for `matchDurationMinutes × rubbers`; a relay match uses one plain
  duration. Rest is 0 until a persisted setting exists (S2). Violations become the existing
  Indonesian errors (`COURT_OCCUPIED`, `COURT_UNAVAILABLE`, `TEAM_ALREADY_PLAYING`, `NOT_FOUND`,
  `INVALID_MATCH_TRANSITION`) or the one new additive code **`SCHEDULE_CONFLICT`** (409: knockout
  order, rest), with every violation (≤20) in `error.details.violations`.
  **Writes:** `PATCH /admin/matches/:id/schedule`, `POST /admin/categories/:id/schedule/auto`, and
  closing/deleting a court each take the transaction advisory lock `schedule:{tournamentId}` first,
  then lock the match row(s), read the whole tournament's schedule, validate, write, audit
  (`SCHEDULE` / `AUTO_SCHEDULE` per match: actor, role, before/after booking, participant coverage
  and advisories) and commit; realtime publishes after commit, unchanged (match revision still
  increments on a booking). IN_PROGRESS, COMPLETED and CANCELLED fixtures can no longer be moved;
  unscheduled matches can still be started. Auto-schedule keeps its old layout but builds the whole
  plan first and refuses it atomically if anything is violated (its `matchDurationMinutes` sets the
  spacing; validation always uses the tournament's estimate). Behaviour changes that are deliberate:
  cross-category player clashes, knockout order and full tie length are now refused; a
  booking-time change on a court closed after it was booked is still accepted (as before).
  **Validation:** scheduler 47/47 (unit, fast-check properties against a brute-force oracle, input-
  order independence, package boundary), domain 584/584, contracts 301/301, database 24/24, API
  100/100 (11 new: three-team group auto-schedule refusal, eight-team knockout order through the
  real bracket path, singles/doubles and doubles-partner clashes across categories, TEAM tie length
  and roster, rubber inheritance, relay, in-progress/completed refusal, court ownership, tenant
  isolation, audit, realtime after commit, and a two-admin race for one court and one player — the
  race test was confirmed to fail with the lock removed), web 124/124. Workspace typecheck, lint
  and production build pass. Playwright initially 5 passed, 3 failed, 1 did not run: the specs were
  stale against commit `15caf06`, which redesigned the scorer screen — fixed in Phase S1.5 below.
  **Known gaps:** see "Scheduling limitations" below.

- Phase S1.5: stale Playwright specs repaired — test-only, no product or domain change. Commit
  `15caf06` redesigned the scorer screen without updating the E2E specs: "Selesaikan gim" became
  "Konfirmasi hasil gim" (shown only once the set score meets the rules, with the point buttons
  locked), "Selesaikan pertandingan" became "Submit hasil pertandingan" (only shown for a decided
  match still open — the server completes a match as soon as its deciding set is confirmed, so the
  usual next screen is "Hasil akhir"), and walkover/retirement moved into the collapsed
  "Opsi pertandingan" region. `apps/e2e/helpers.ts` gained `openMatchOptions` and
  `confirmSetResult`; `confirmOutcomeDialog` opens the options region and clicks inside it;
  `realtime-reconnect` and `team-normal-tie` use these helpers instead of their own copies. The
  lifecycle spec's fifth test had been skipped by its serial group after the fourth failed.
  **Validation:** Playwright 9/9 (lifecycle 5, reconnect 1, TEAM NORMAL 2, RELAY 1), clean exit;
  e2e typecheck and lint pass.

- Phase S2: scheduling data model and planning foundation — migration **`0016_scheduling_foundation`**
  (additive). `tournaments.min_rest_minutes` (default 20 for new tournaments; **existing tournaments
  backfilled with 0**, the rule they were scheduled under), `schedule_buffer_minutes` (court
  changeover, default 0), `schedule_revision`; `tournament_categories.match_duration_minutes`
  (nullable, falls back to the tournament's; one rubber for a tie, a whole relay); on `matches`,
  `planned_duration_minutes` (captured on every booking write — a later settings change never stretches
  an existing booking; pre-S2 bookings have none and use the current estimate) and
  `schedule_locked_at/_by`; tables `tournament_sessions`, `court_unavailability`, `schedule_runs`,
  `schedule_run_assignments` (composite FKs keep run, match and court in one tournament; triggers
  freeze decided runs and refuse direct deletes, while tournament/match cascades still clean up).
  **Scheduler core** gained `unavailableIntervals` per resource, `resourceChangeoverMinutes` and
  `planningWindows` (codes `RESOURCE_UNAVAILABLE_WINDOW`, `RESOURCE_CHANGEOVER`,
  `OUTSIDE_PLANNING_WINDOW`); still no workspace imports. **Adapter** reads rest, buffer, sessions
  (only when any exist), closures, locks and per-booking durations. **Policies:** sessions are optional
  (none → any time; never invented hours); sessions may touch, never overlap; a closure never moves a
  booking, it reports the ones it hits and refuses new ones; a lock needs a complete booking on a
  not-yet-started fixture, blocks manual and automatic moves until unlocked, never touches the match's
  scoring revision; regenerated fixtures (stage reset, group membership change) drop their bookings and
  locks with them. **Schedule revision** increments in the same transaction for bookings,
  auto-schedule, locks/unlocks, sessions, closures, courts added/closed/removed, tournament/category
  duration, rest/buffer, group activation, bracket generation, stage reset and group membership
  changes — never for score recording (see limitations). Every scheduling mutation accepts optional
  `expectedScheduleRevision` (`STALE_REVISION` on mismatch). **API:** `GET/PATCH
  /admin/tournaments/:id/scheduling`, `POST /admin/tournaments/:id/sessions`, `PATCH/DELETE
  /admin/sessions/:id`, `POST /admin/courts/:id/unavailability`, `DELETE
  /admin/court-unavailability/:id`, `POST/DELETE /admin/matches/:id/schedule-lock`, `GET
  /admin/tournaments/:id/schedule-runs`, `GET /admin/schedule-runs/:id`; a category's duration stays
  editable after the draw; new codes `SCHEDULE_LOCKED`; tenant kinds `session`, `courtUnavailability`,
  `scheduleRun`. Run creation/discard are service methods only (S3/S4). See
  [ADR-024](../architecture/decisions.md#adr-024).
  **Validation:** scheduler 53/53, domain 584/584, contracts 309/309, database 30/30 (0016 preservation
  test, constraints, run triggers), API 108/108 (8 new S2 scenarios; the S1 fixture now sets rest 0
  explicitly), web 124/124, Playwright 9/9; workspace typecheck, lint and build pass. **PostgreSQL 10:**
  verified on a throwaway `postgres:10-alpine` (10.23): 0016 and its triggers apply and behave, **but
  migration 0015 (committed before S2) uses `EXECUTE FUNCTION`, which PostgreSQL 10 rejects** — the
  committed chain fails there at 0015; with only that keyword changed to `EXECUTE PROCEDURE` all 17
  migrations apply. 0015 was not rewritten. A clone of the development database migrated cleanly with
  bookings byte-identical (the development database itself was not migrated).

- Phase S2.1: PostgreSQL 10 compatibility of migration 0015 — the two `CREATE TRIGGER` statements in
  `0015_team_relay.sql` now say `EXECUTE PROCEDURE` (PostgreSQL 10+) instead of `EXECUTE FUNCTION`
  (11+); nothing else changed. **Safe for existing databases:** the Drizzle migrator decides what to run
  only from the journal timestamp versus the last applied `created_at`; the stored file hash is never
  compared, so a database that already applied 0015 neither re-runs nor rejects it (verified: a clone of
  the development database moved 16 → 17 applied migrations, 0016 only). On PostgreSQL 11+ the two
  keywords produce the identical trigger (`pg_get_triggerdef` matches between the development database,
  created with the old text, and a fresh database created with the new). A PostgreSQL 10 server that
  received the old 0015 rolled the whole pending batch back (one transaction), so it stays at 0014 and
  applies the corrected file on its next deploy. **Verified:** fresh PostgreSQL 10.23 runs all 17
  migrations (and a rerun is harmless) with all four relay-trigger behaviours correct; fresh PostgreSQL
  17.11 database tests 30/30; API 108/108. Production was not accessed.

- **Phase S3: scheduling solver producing draft runs.** See [ADR-025](../architecture/decisions.md#adr-025) and `packages/scheduler/README.md`.

  **Solver.** `generateSchedule(input, options)` in `@tournament/scheduler` is still pure, with zero dependencies and no workspace imports.
  - Construction: a greedy, earliest-feasible-slot pass in dependency order.
  - Improvement: seeded local search with four moves: relocate, swap, chain shift and ruin-and-recreate.
  - Objective: lexicographic, with unscheduled items first, then a weighted soft cost: makespan in window minutes, court idle (including leading idle), players' wait beyond rest, utilisation imbalance, lateness and changed bookings.
  - Final check: the existing validator, after which the result is reported as `NOT_PROVEN` optimal.
  - Determinism: the result is deep-equal for any input order, host or timezone. Input is sorted by id, the generator is seeded mulberry32, budgets count evaluations, and instants are formatted without `Date`.
  - Unscheduled fixtures carry structured `PROVEN`/`HEURISTIC` reasons, plus a capacity bound that proves when demand exceeds supply.

  The validator's public API and behaviour are unchanged; `formatInstant` was added.

  **Adapter.** `buildTournamentSolverInput` maps every fixture type and booking state:
  - Every open fixture becomes one item: TEAM ties take their whole roster and duration × rubbers; RELAY matches take one match length.
  - Knockout wiring becomes dependencies that carry rest, and unresolved sides are provisional.
  - Locked and in-progress bookings are fixed, and keep their captured duration.
  - Out-of-scope categories keep their bookings.

  **Service and API.** `POST /admin/tournaments/:id/schedule-runs`:
  1. Reads a REPEATABLE READ read-only snapshot.
  2. Solves outside any transaction.
  3. Persists the DRAFT run and its assignments under the schedule lock, only if both the revision and the planning-input hash are unchanged; otherwise it returns `STALE_REVISION`.

  The run stores metrics, Indonesian unscheduled reasons and findings (`ERROR`/`WARNING`/`BASELINE`). Public bookings and the revision never change. Server caps: `maxIterations` ≤ 3000 and 60 000 slot searches.

  New contracts:
  - `generateScheduleRunRequestSchema`
  - `generatedScheduleRunMetricsSchema`
  - `scheduleRunFindingSchema`

  **Benchmarks** (Ryzen 7 4800H, Node 22.22, default budget):

  | Workload | Time | Notes |
  |---|---|---|
  | 16 matches / 2 courts | 0.12 s | |
  | 64 / 4 | 0.35 s | |
  | 128 / 6 | 0.64 s | target < 2 s met |
  | 256 / 8 | 1.33 s | |

  - All feasible workloads are 100 % placed.
  - Soft cost is 20–30 % below the greedy plan.
  - In the over-capacity case, local search places 54 of 64 against greedy's 48, and the capacity bound proves 64 cannot fit.
  - Final validation takes ≤ 1.5 ms.

  **Validation:**

  | Suite | Result |
  |---|---|
  | Scheduler | 88/88 (35 new solver tests, including fast-check properties for brute-force hard constraints, input-order independence and never-worse-than-greedy; a mutation check confirmed they fail when the rest rule is disabled) |
  | Domain | 584/584 |
  | Contracts | 312/312 |
  | Database | 30/30 |
  | API | 115/115 (7 new S3 scenarios: multi-category with TEAM tie, knockout ordering, locks and in-progress, proven reasons, stale snapshot via a test hook (a mutation check confirmed it), tenant isolation and input refusal, RELAY) |
  | Web | 124/124 |
  | Playwright | 9/9 |

  Workspace typecheck, lint and production build pass. No migration.

- **Phase S4: draft preview, revalidation and atomic apply.** See [ADR-026](../architecture/decisions.md#adr-026). No migration.

  **Review module.** A pure evaluation in `apps/api/src/application/schedule-run-review.ts`:
  - **Classification:** each fixture of a run against the live schedule is `NEWLY_SCHEDULED`, `RESCHEDULED`, `UNCHANGED`, `PRESERVED_LOCKED`, `UNSCHEDULED` or `CONFLICTED`, with Indonesian explanations.
  - **Staleness:** detected through both the base revision and the planning-input hash.
  - **Fixture checks:** closed, started and missing fixtures, changed locks, and changed durations.
  - **Re-validation:** the hard constraints of the complete proposal are re-checked against the live state.
  - **Output:** an ordered list of blockers; the first is what an apply answers with.

  **Endpoints:**
  - `GET /admin/schedule-runs/:id/preview`
  - `POST /admin/schedule-runs/:id/validate` (advisory; read-only snapshot, no locks)
  - `POST /admin/schedule-runs/:id/apply` (`expectedScheduleRevision` required, `acknowledgeWarnings`)
  - `POST /admin/schedule-runs/:id/discard`

  **Apply** is one transaction:
  1. Take the schedule lock, then lock the run row.
  2. Require DRAFT and the expected revision.
  3. Row-lock the run's fixtures.
  4. Rebuild and re-evaluate the run.
  5. Refuse PARTIAL runs; require confirmation for possible knockout-winner clashes.
  6. Write the bookings, with rubbers following their tie.
  7. Increment the revision once, and only if something changed.
  8. Mark the run APPLIED and write one `APPLY_SCHEDULE_RUN` audit row with every before/after booking.
  9. Publish realtime events after commit only: one tournament event, one per category, and per match up to 50.

  Discard takes the same locks.

  New 409 codes:
  - `SCHEDULE_RUN_APPLIED`
  - `SCHEDULE_RUN_DISCARDED`
  - `SCHEDULE_RUN_PARTIAL`
  - `SCHEDULE_RUN_STALE`
  - `SCHEDULE_RUN_NEEDS_CONFIRMATION`

  The terminal-state transitions now answer with the first two instead of `INVALID_STATE_TRANSITION`.

  New contracts:
  - `scheduleRunPreviewSchema`
  - `scheduleRunValidationSchema`
  - `scheduleRunFixtureComparisonSchema`
  - `scheduleRunBlockerSchema`
  - `applyScheduleRunRequestSchema`
  - `discardScheduleRunRequestSchema`
  - `scheduleRunApplyResultSchema`

  **Fixed:**
  - The planning-input hash depended on the order PostgreSQL returned a team's players in, which could make a just-generated run look stale. Participants are now sorted in the loader and in the hash.
  - Existing drafts' stored hashes may no longer match, so they report stale and need regenerating; drafts only, no bookings are affected.

  **Validation:**

  | Suite | Result |
  |---|---|
  | Scheduler | 88/88 |
  | Domain | 584/584 |
  | Contracts | 314/314 |
  | Database | 30/30 |
  | API | 124/124 (9 new S4 scenarios, below) |
  | Web | 124/124 |
  | Playwright | 9/9 |

  The new S4 scenarios cover:
  - preview classification;
  - an atomic apply with audit and post-commit events;
  - idempotent retry;
  - the public schedule;
  - partial refusal and discard-once;
  - court, player, rest and knockout-order re-validation;
  - advancement after generation;
  - closures, sessions, durations, locks, started and completed matches;
  - expected-revision mismatch;
  - relay apply;
  - full rollback;
  - provisional-winner confirmation;
  - concurrency on real PostgreSQL: the same run twice, two runs, apply against manual booking, apply against discard, and a held-open apply that blocks a second;
  - tenant isolation.

  Mutation checks: disabling the input-hash check fails the advancement and duration tests.

  Workspace typecheck, lint and production build pass.

- **Phase S5: admin scheduling planner UI.** See [ADR-027](../architecture/decisions.md#adr-027).

  **Route.** `/admin/tournaments/:id/scheduling`, linked as "Perencana jadwal" from the tournament workspace. It uses the existing admin shell, cards, dialogs, tabs and toasts. Authorization is the API's tenant check; a refusal is shown, not data.

  **Overview.** Revision, scheduled and unscheduled fixtures, available courts, active sessions, locked fixtures, and the latest run.

  **Tabs:**
  - **Papan jadwal (board):**
    - courts × tournament-local time, one day at a time across multi-day sessions;
    - each card is as tall as its booking (ties: rubbers × duration);
    - locks and finished matches are marked;
    - unscheduled fixtures are listed;
    - a table view is the default below 768 px.
    - A card opens a dialog with lock/unlock (revision-guarded), an explanation for in-progress or finished matches, and a link to the existing manual editor.
  - **Pengaturan (settings):**
    - rest and buffer, which never overwrite an unsaved edit and flag a concurrent change;
    - category durations;
    - sessions (add, edit, delete);
    - court closures, showing the bookings they hit;
    - all sent with `expectedScheduleRevision`; `STALE_REVISION` reloads and keeps the input.
  - **Rencana otomatis (automatic plans):**
    - **Generate:** seed, horizon in venue time, keep existing bookings, iteration budget (≤ 3000), four weights, and the policy for unknown knockout participants. The submit button is disabled while generating.
    - **Runs:** a list with current/stale status.
    - **Preview:** counts and filters per classification, previous and proposed booking per fixture, quality metrics stated as heuristic and not optimal, and a draft board.
    - **Validate:** advisory, with blockers and warnings separated, stale status, and unresolved knockout participants.
    - **Apply:** the dialog re-reads the preview when opened, shows the affected count and warnings, requires acknowledgement when asked, sends that fresh revision, and confirms only after the API succeeds. Stale errors offer "Buat ulang rencana", which regenerates from the run's own parameters.
    - **Discard:** confirmed, and explains that published bookings stay.

  **API (read-only).** `GET /admin/tournaments/:id/schedule-board` (`scheduleBoardSchema`): every non-rubber fixture with its booking, effective duration (captured or estimated), rubbers, lock, `movable`/`lockable` and team labels, plus courts, timezone, revision and the newest run, from one `REPEATABLE READ` snapshot.

  **Time.** `apps/web/src/lib/schedule-time.ts` formats and parses in the tournament's IANA zone with `Intl`, including across DST changes, never in the browser's zone.

  **Realtime.** Subscribes to the tournament room. Events, window focus and every write reload silently. A revision jump the admin did not cause shows a banner, and previews refetch, which drops older validation answers.

  **Fixes found by the new tests:**
  - The session form overflowed its half-width card (Playwright screenshot); now laid out in two rows.
  - The planner Playwright spec uses its registration's session instead of logins, so the suite stays under the login rate limit (5).
  - The apply dialog stayed busy while the planner reloaded after a successful apply, so it ignored close requests; it now releases as soon as the API answers (unit test fails without the fix).

  **Validation:**

  | Suite | Result |
  |---|---|
  | Scheduler | 88/88 |
  | Domain | 584/584 |
  | Contracts | 314/314 |
  | Database | 30/30 |
  | API | 125/125 (board endpoint) |
  | Web | 140/140 (16 new: planner, grid scale, workspace link; one more assertion for the dialog fix) |
  | Playwright | 11/11 (2 new: configure → generate → preview → validate → apply → public schedule with a phone-width check, and generate → change → stale apply → regenerate → apply) |

  Workspace typecheck, lint and production build pass. 300 bookings render in about 340 ms in jsdom, so no virtualization.

## Scheduling limitations (after Phase S5)

- Knockout advancement (`propagateKnockout`) fills a booked later-round match without
  re-validating it, and does not move the schedule revision; a newly known player may clash with a
  booking in another category, and a draft run's participant assumptions may go out of date. Result
  recording must never be blocked by scheduling. The S4 apply step must therefore re-validate against
  the current state, not only compare revisions.
- Pre-S2 bookings (no duration snapshot) follow the current estimate until rewritten.
- Bookings use planned times only: a match that starts late is not considered (S6).
- Session overlap is prevented by the application under the schedule lock, not by a database
  constraint (no `btree_gist` on the target host).
- Per-round durations are not modelled (one estimate per category); a possible extension.
- Third-place matches are never generated by the current bracket path, so none are mapped.
- The admin match page still offers the schedule form for started/finished matches (saving shows
  the API's refusal), and its client-side clash hints are team-level only; the API is authoritative.
- Auto-schedule emits one realtime event per match, as before.
- The solver is heuristic. Plans are not proven optimal. A `HEURISTIC` unscheduled reason is not a proof, and `PROVEN` holds at the configured start granularity (default 5 minutes).
- Generation runs on the request thread: about 1.3 s for 256 fixtures by default, and up to about 2.5 s at the caps. Worker threads are deferred (ADR-025).
- The planner has no drag-and-drop: manual changes go through the existing match editor (a possible later enhancement).
- The planner is as fresh as its last reload; realtime is best-effort, so it also reloads on focus and after every write.
- A local development database must be migrated (`npm run db:migrate`) after new migrations; S2 left the dev database at 0015 on purpose, which made the dev API fail on scheduling columns until migrated (done on 2026-11-13, with a backup).
- A PARTIAL run cannot be applied; partial apply is deliberately not offered (its semantics need a decision).
- During a live tournament any started or finished match makes outstanding drafts stale (by design: the planning-input hash covers statuses and participants), so drafts are short-lived on match days.
- Realtime events after an apply are best-effort (no outbox), like every other event; above 50 changed fixtures only tournament and category events are sent.
- One audit row per apply carries every before/after booking; there are no per-match audit rows for an apply.
- Cross-tenant run ids answer 403 while unknown ids answer 404 (the existing tenant-middleware convention).
- Possible knockout winners are kept apart when room allows. Otherwise they are warnings, never guarantees, and the validator's advisories look one level deep.
- No per-court eligibility data exists yet (any live court may host any category). The solver supports eligibility once it is modelled.
- With default weights, the solver may finish slightly later in exchange for much shorter waits (for example, +55 minutes of makespan against −5 060 minutes of waiting at 256 fixtures). Organisers can raise the `makespan` weight.
- The S1 category auto-scheduler (round-robin layout) is unchanged and independent of the solver.

## Current architecture

The npm workspace contains `@tournament/domain`, `@tournament/scheduler`, `@tournament/contracts`,
`@tournament/database`, `@tournament/api`, and `@tournament/web`. Domain and scheduler remain
dependency-free (the scheduler may not import any workspace package); contracts depends only on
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

(Phase 12.6.1: the suite is now 8 tests — lifecycle 5, reconnect 1, TEAM NORMAL 2 — all passing.)
All 6 tests then passed under the real `npx playwright test` CLI runner (previously documented as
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

Scheduler track: Phases S1, S1.5, S2, S2.1, S3, S4 and S5 are complete. Phase S6 starts only after approval. Tournament track: Phase 12.9 is the next planning boundary. TEAM RELAY
integration is complete; confirm the Phase 12.9 scope before implementing further work. Completed relay corrections and bulk squad
withdrawal remain subject to the explicit safety restrictions documented above.

MatchEvent history, exact undo, offline scoring, Redis-backed horizontal realtime scaling, payments,
community billing, organization hierarchies, and deployment automation remain outside the current
scope.