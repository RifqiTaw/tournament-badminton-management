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
- Printable documents and Excel export (admin only, web-only, no API or migration change).
  `/print/categories/:id/bracket`, `/print/categories/:id/standings` and
  `/print/tournaments/:id/schedule` render A4 sheets outside the admin shell, opened in a new tab
  from the Bagan and Klasemen tabs and the Pertandingan page. PDF comes from the browser's print
  dialog (`document.title` names the file); "Unduh Excel" writes a real .xlsx through a
  dependency-free store-only ZIP writer (`apps/web/src/lib/export/xlsx.ts`). The bracket prints as
  a connected tree (brackets above 32 positions split into 32-position parts plus a finals page),
  with final placings (both semifinal losers share third without a third-place match). Standings
  print per group with that group's results. The schedule prints by day in the tournament's own
  time zone, either as a court board or one page per court, filterable by day and category.
  Print and spreadsheet read the same row builders (`lib/export/competition-export.ts`).
- Withdrawal can remove the leaver's group results (the BWF rule). `POST /admin/teams/:id/withdraw`
  and `/disqualify` accept `groupResults: "KEEP" | "VOID"` (omitted = KEEP, unchanged behaviour). VOID
  cancels every group match of the team, played or not (rubbers of a team tie with it), so opponents
  keep no win or walkover from them; knockout matches still become walkovers. The standings engine
  ranks a non-active team with no record last, one row each, so it cannot tie with real teams or hold
  up qualification. Refused after the group stage is `COMPLETED` and for relay categories; the audit
  entry keeps what was removed. The admin team list shows a "Hapus semua hasil pertandingan grup"
  checkbox in both dialogs when the category has a group stage. No migration. Domain 596, contracts
  303, API 115 (new: 5 integration tests on Postgres), web 162. Known unrelated failure:
  `database/tests/integration/relay-migration.test.ts` inserts `scorer_device_id` (migration 0016)
  into a database migrated only through 0015.
- Court-phone PWA. The scorer screens install as their own app ("Wasit", `public/scorer.webmanifest`,
  scope `/scorer`) and keep opening without a connection. `public/scorer-sw.js` (registered by the
  scorer layout, production builds only) serves `/scorer` pages network-first with a 4 s timeout and
  falls back to the copy saved on the last visit, or a short offline notice for a page never opened
  on that phone; hashed `/_next/static` files are cache-first; API, Socket.IO and RSC requests are
  never cached. Offline, the session refresh cannot run, so `AuthProvider` opens `/scorer` pages on
  the last signed-in user (`courtcontrol.offlineUser.v1`, cleared on logout or a 401) with no token,
  and retries every 15 s and on `online` until a real session is back. A match page opens on this
  phone's last copy of the match when the server is unreachable. `scripts/build-deploy.mjs` now
  ships `apps/web/public`. Verified in Chromium against a production build (offline reload,
  offline notice, `/admin` untouched); web 199 tests.
- Public load handling and a VPS deployment kit. Found on production: `TRUST_PROXY` is unset and every
  browser request reaches the API through the web host's `/api/v1` rewrite, so the public endpoints'
  limit of 120 requests/min is keyed on the proxy and shared by ALL spectators (a forged
  `X-Forwarded-For` did not move the counter). The limit is now `PUBLIC_RATE_LIMIT_PER_MINUTE`
  (default 120, `.env.production` sets 6000), and `apps/api/src/middleware/public-cache.ts` answers
  public GETs from a 3-second memory that every realtime publication empties first (wired in
  `server.ts` only, so tests run uncached; `x-cache: HIT|MISS`). Production Socket.IO runs on HTTP
  long-polling because the shared host rejects WebSocket upgrades (400). `ops/vps/` holds a pm2
  config (one API process: Socket.IO state is in memory), the nginx config (one domain; `/socket.io`
  with WebSocket upgrade, `/api` to the API, the rest to the web, `X-Forwarded-For` overwritten,
  `TRUST_PROXY=1`), and server setup, update and backup scripts; `npm run deploy:build -- --env
  .env.vps --out deploy-vps` builds the VPS packages (NEXT_PUBLIC_* are fixed at build time).
  `ops/loadtest/spectators.mjs` simulates spectators (sockets plus polling). Walkthrough in
  `docs/panduan/deploy-vps.md`. API 143 tests; a local run of 150 simulated spectators connected
  100% over WebSocket with 266 of 270 requests served from cache.
- Production moved to the VPS on 2026-11-27 (Biznet Gio NEO Lite MS 4.4, Ubuntu 24.04, IPv4 only).
  The scripts now ran for real: `setup-server.sh` takes the app user's SSH key from the sudo user,
  because Biznet blocks root logins with a forced command in root's `authorized_keys`;
  `restore-database.sh` (new) backs up, replaces and reloads the database from a
  `pg_dump --no-owner --no-privileges` file (phpPgAdmin's export came out empty on the host, so the
  dump is taken in the cPanel Terminal). The cutover needed the AAAA records deleted as well, or
  Let's Encrypt validated against the old host over IPv6. Over HTTPS, 30 simulated spectators all
  connected by WebSocket (median 36 ms). The main site, TMS, email and the DNS zone stay on the
  Domainesia host.
- Shared-hosting mode for public live scores. `NEXT_PUBLIC_PUBLIC_LIVE=polling` (set in
  `.env.production`, not in `.env.vps`): signed-out visitors open no Socket.IO connection, since on a
  host without WebSocket each one would hold a long-poll request open; their live screens poll every
  5 s (15 s while nothing on screen is live) and show no "disconnected" banner. Signed-in screens
  (scorer, monitor, admin) keep their socket. `useLiveMatches` takes the tournament `slug` and then
  reads `/public/tournaments/:slug/live` once per tick instead of one request per match, which also
  picks up matches that started after the page loaded; a finished match is read once for its final
  score and no longer polled. `NEXT_PUBLIC_PUBLIC_API_BASE_URL` (production: the API host) sends
  those reads straight to the API instead of through the web app's `/api/v1` rewrite (CORS already
  allows the web origin). Web 204 tests (new: polling hook, provider mode).

- Relay segments can be played three a side (migration `0029_relay_three_a_side`). `Discipline` gains
  `TRIPLES`, valid only as a relay segment kind: the contract splits `disciplineSchema` (all three) from
  `categoryDisciplineSchema` (singles/doubles, used by categories, imports, TMS sync and tie rubbers), and
  `validateTieRubbers` refuses it. `lineupSize` gives 3, so `validateLineup` needs exactly three distinct
  squad players; mixed stays doubles-only. The migration only adds the enum value and widens
  `chk_relay_segment_lineups` to 1-3 distinct players, none on both sides; existing rows already satisfy it.
  A relay with a three-a-side segment needs a squad of at least three (create, update and the draw all
  check it, whichever of squad size and segments is changed first). The relay roster projection carries each
  player's `gradeLabel` (the player record first, the registration snapshot as fallback), also on public
  screens, and the lineup pickers show it as "Name · B". Group/knockout flow is unchanged: the event this
  was built for (4 x 15 points, segments 1-3 doubles and segment 4 three a side; 6 groups of 4, group winners
  plus the 2 best runners-up into a bracket of 8) is rehearsed end to end by the API test "event rehearsal"
  (43 matches). To set that up, use "top 1 per group" with "include best thirds" = 2: that setting means
  "the best teams just below the cut", so with one direct place per group it picks runners-up.
  **Known gaps found by the rehearsal:** (1) `knockout.thirdPlaceMatch` only draws the third-place slots; no
  fixture is created for them and the semi-final losers are never moved in (any category, not only relay),
  so leave it off; tracked as an `it.todo`. (2) The TV board and court monitor write player names on one
  line ("A / B / C"), so three names per side are cut harder than a doubles pair; not yet adjusted.
  Validation: domain 606, contracts 306, database 26, web 387 and the 9 relay API tests pass; the full API
  run had 3 timing failures (a clock jump while the machine slept) that pass when rerun.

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

Phase 12.9 is the next planning boundary. TEAM RELAY integration is complete; confirm the
Phase 12.9 scope before implementing further work. Completed relay corrections and bulk squad
withdrawal remain subject to the explicit safety restrictions documented above.

MatchEvent history, exact undo, offline scoring, Redis-backed horizontal realtime scaling, payments,
community billing, organization hierarchies, and deployment automation remain outside the current
scope.