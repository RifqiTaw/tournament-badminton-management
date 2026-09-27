import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { apiLogin, matchesForCategory, stagesForCategory, teamsByName, type AdminMatchRef } from '../api-client.js';
import { freshUser, type TestUser } from '../fixtures.js';
import { confirmDialog, confirmOutcomeDialog, createCommunity, inviteMember, register, registerAndAcceptInvite, scorePointsToWin } from '../helpers.js';

/**
 * Proves the full multi-community model end to end (MC-11), through the real Admin,
 * Scorer, Communities, Invitation, and Public applications — no seeded accounts, no
 * global role, nothing pre-inserted into the database. Every identity registers
 * itself, exactly like a real user would:
 *
 *  1. User A registers, creates Community A, becomes its OWNER, and builds
 *     Tournament A through the group draw (the preserved single-tournament golden
 *     path from the pre-migration suite).
 *  2. User B is invited to Community A and joins as ADMIN through the real
 *     invite-link flow, registering fresh rather than signing in to an existing
 *     account.
 *  3. User C is invited to Community A, joins as MEMBER, is assigned to score
 *     Tournament A's matches, and plays them to a decided champion.
 *  4. An anonymous viewer watches Tournament A's bracket and results live, with no
 *     manual reload, alongside Admin — the same realtime propagation proof the
 *     pre-migration suite made, now carried by a MEMBER-scoped scorer rather than a
 *     global SCORER role.
 *  5. Community B, created by an unrelated User D, is verified isolated from
 *     Community A in the admin UI.
 *
 * Tests share state (browser contexts, ids) through module-level variables, which is
 * safe only because `mode: 'serial'` guarantees they run in order, in one worker.
 *
 * Scoring is configured to "first to 3, win by 1" so each set finishes in three taps
 * instead of a realistic 21-point game — a speed choice for the suite, not a claim
 * about real badminton scoring rules.
 */

const PLAYERS = ['Alice Anderson', 'Bob Brown', 'Cara Chen', 'Dan Diaz'];

test.describe.configure({ mode: 'serial' });

let userA: TestUser;
let userB: TestUser;
let userC: TestUser;

let adminContext: BrowserContext;
let adminPage: Page;
let scorerContext: BrowserContext;
let scorerPage: Page;

let communityAId = '';
let communityAName = '';
let tournamentId = '';
let tournamentSlug = '';
let categoryId = '';
let adminToken = '';
let groupMatches: AdminMatchRef[] = [];

test('User A registers, creates Community A, becomes its OWNER, and builds Tournament A through the group draw', async ({ browser }) => {
  test.setTimeout(150_000);
  const suffix = Date.now();
  userA = freshUser('owner-a');
  communityAName = `Community A ${suffix}`;

  adminContext = await browser.newContext();
  adminPage = await adminContext.newPage();

  await test.step('User A registers a brand-new account', async () => {
    await register(adminPage, userA);
    await adminPage.waitForURL(/\/communities(\/|$|\?)/);
  });

  await test.step('User A creates Community A and becomes its OWNER', async () => {
    await createCommunity(adminPage, communityAName, `community-a-${suffix}`);
    await adminPage.goto('/communities');
    await expect(adminPage.getByRole('heading', { name: communityAName })).toBeVisible();
    await expect(adminPage.getByText('OWNER', { exact: true })).toBeVisible();
    await adminPage.getByRole('link', { name: 'Members', exact: true }).click();
    await adminPage.waitForURL(/\/communities\/[^/]+$/);
    communityAId = new URL(adminPage.url()).pathname.split('/').pop()!;
  });

  tournamentSlug = `e2e-tournament-a-${suffix}`;
  await test.step('Admin creates Tournament A', async () => {
    await adminPage.goto('/admin/tournaments');
    await adminPage.getByRole('button', { name: 'New tournament', exact: true }).click();
    const dialog = adminPage.getByRole('dialog');
    await dialog.getByLabel('Name').fill(`Tournament A ${suffix}`);
    await dialog.getByLabel('Slug').fill(tournamentSlug);
    await dialog.getByRole('button', { name: 'Create tournament', exact: true }).click();
    await adminPage.waitForURL(/\/admin\/tournaments\/[^/]+$/);
    tournamentId = new URL(adminPage.url()).pathname.split('/').pop()!;
  });

  await test.step('Admin creates a category', async () => {
    await adminPage.goto(`/admin/tournaments/${tournamentId}/categories`);
    await adminPage.getByRole('button', { name: 'New category', exact: true }).click();
    const dialog = adminPage.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Singles');
    await dialog.getByLabel('Minimum teams').fill('4');
    await dialog.getByRole('button', { name: 'Create category', exact: true }).click();
    await expect(adminPage.getByRole('dialog')).toBeHidden();
    await adminPage.getByRole('link', { name: 'Open category', exact: true }).click();
    await adminPage.waitForURL(/\/admin\/categories\/[^/?]+/);
    categoryId = new URL(adminPage.url()).pathname.split('/').pop()!;
  });

  await test.step('Admin configures a fast, deterministic two-group format', async () => {
    await adminPage.goto(`/admin/categories/${categoryId}?tab=configuration`);
    const groupStage = adminPage.getByRole('group', { name: /Group stage/ });
    await groupStage.getByLabel('Group count').fill('2');
    await groupStage.getByLabel('Teams per group').fill('2');
    const scoring = adminPage.getByRole('group', { name: /Scoring/ });
    await scoring.getByLabel('Best of').fill('1');
    await scoring.getByLabel('Points to win').fill('3');
    await scoring.getByLabel('Win by').fill('1');
    await scoring.getByLabel('Maximum points').fill('3');
    const qualification = adminPage.getByRole('group', { name: /Qualification/ });
    await qualification.getByLabel('Top per group').fill('1');
    await adminPage.getByRole('button', { name: 'Save configuration', exact: true }).click();
    // The success toast is transient; the version badge bump is the durable proof the
    // save round-tripped through the server.
    await expect(adminPage.getByText('Version 2', { exact: true })).toBeVisible();
  });

  await test.step('Admin opens registration', async () => {
    await adminPage.goto(`/admin/tournaments/${tournamentId}`);
    await confirmDialog(adminPage, adminPage.getByRole('button', { name: 'Publish', exact: true }));
    await expect(adminPage.getByText('REGISTRATION OPEN', { exact: false })).toBeVisible();
  });

  await test.step('Admin creates four players', async () => {
    await adminPage.goto('/admin/players');
    for (const fullName of PLAYERS) {
      await adminPage.getByRole('button', { name: 'New player', exact: true }).click();
      const dialog = adminPage.getByRole('dialog');
      await dialog.getByLabel('Full name').fill(fullName);
      await dialog.getByRole('button', { name: 'Save player', exact: true }).click();
      await expect(adminPage.getByRole('dialog')).toBeHidden();
    }
  });

  await test.step('Admin registers and confirms each player, materializing a team', async () => {
    await adminPage.goto(`/admin/categories/${categoryId}?tab=registrations`);
    for (const fullName of PLAYERS) {
      await adminPage.getByLabel('Player one').selectOption({ label: fullName });
      await adminPage.getByRole('button', { name: 'Add registration', exact: true }).click();
      const row = adminPage.getByRole('row', { name: new RegExp(fullName) });
      await expect(row).toBeVisible();
      await confirmDialog(adminPage, row.getByRole('button', { name: 'Confirm', exact: true }));
      await expect(row.getByText('CONFIRMED', { exact: false })).toBeVisible();
    }
    await expect(adminPage.getByText('Teams and pairs')).toBeVisible();
    await expect(adminPage.locator('text=No confirmed teams')).toHaveCount(0);
  });

  await test.step('Admin creates the stage plan and activates the group draw', async () => {
    await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);
    await adminPage.getByRole('button', { name: 'Create stage plan', exact: true }).click();
    const activateStage = adminPage.getByRole('button', { name: 'Activate stage', exact: true });
    await expect(activateStage).toBeVisible();
    await confirmDialog(adminPage, activateStage);
    // Activation itself resolves, then the panel awaits its own group/fixture refetch
    // AND a realtime-triggered category refetch that can land in either order — the
    // default 10s can be tight on a freshly-started production server's first few
    // requests (no JIT warmup yet), even though the data itself is correct by the time
    // either refetch actually completes (confirmed against the real network trace).
    await expect(adminPage.getByRole('heading', { name: 'Groups' })).toBeVisible({ timeout: 20_000 });
    const fixturesHeading = adminPage.getByRole('heading', { name: 'Generated fixtures' });
    await expect(fixturesHeading).toBeVisible();
    await expect(adminPage.getByRole('row').filter({ hasText: 'vs' })).toHaveCount(2);
  });
});

test('User B is invited to Community A and joins as ADMIN through the invite link, registering fresh', async ({ browser }) => {
  userB = freshUser('admin-b');
  let invitationLink = '';

  await test.step('User A invites User B as ADMIN', async () => {
    await adminPage.goto(`/communities/${communityAId}`);
    invitationLink = await inviteMember(adminPage, userB.email, 'ADMIN');
  });

  const bContext = await browser.newContext();
  const bPage = await bContext.newPage();

  await test.step('User B (anonymous) opens the one-time link and sees the invitation preview', async () => {
    await bPage.goto(invitationLink);
    await expect(bPage.getByRole('heading', { name: `Join ${communityAName}` })).toBeVisible();
    await expect(bPage.getByText('invited to join as admin', { exact: false })).toBeVisible();
    await expect(bPage.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
    await expect(bPage.getByRole('link', { name: 'Create account', exact: true })).toBeVisible();
  });

  await test.step('User B registers a new account from the invite (not an existing one) and accepts', async () => {
    await registerAndAcceptInvite(bPage, invitationLink, userB);
  });

  await test.step('User B now appears as an ADMIN member of Community A', async () => {
    await expect(bPage.getByRole('heading', { name: communityAName })).toBeVisible();
    await expect(bPage.getByText('ADMIN', { exact: true })).toBeVisible();
  });

  await bContext.close();
});

test('User C is invited to Community A, joins as MEMBER, and is assigned to score Tournament A matches', async ({ browser }) => {
  userC = freshUser('scorer-c');

  await test.step('User A invites User C as MEMBER and User C registers fresh from the link', async () => {
    await adminPage.goto(`/communities/${communityAId}`);
    const invitationLink = await inviteMember(adminPage, userC.email, 'MEMBER');
    scorerContext = await browser.newContext();
    scorerPage = await scorerContext.newPage();
    await registerAndAcceptInvite(scorerPage, invitationLink, userC);
  });

  await test.step('User C appears as a MEMBER of Community A', async () => {
    await expect(scorerPage.getByRole('heading', { name: communityAName })).toBeVisible();
    await expect(scorerPage.getByText('MEMBER', { exact: true })).toBeVisible();
  });

  adminToken = await apiLogin(userA.email, userA.password);
  let groupStageId = '';
  await test.step('Resolve the generated group matches through the real API', async () => {
    const stages = await stagesForCategory(adminToken, categoryId);
    groupStageId = stages.find((stage) => stage.type === 'GROUP')!.id;
    const matches = await matchesForCategory(adminToken, categoryId);
    groupMatches = matches.filter((match) => match.stageId === groupStageId);
    expect(groupMatches).toHaveLength(2);
  });

  await test.step('Admin assigns User C as scorer for both group matches', async () => {
    for (const match of groupMatches) {
      await adminPage.goto(`/admin/matches/${match.id}?tournamentId=${tournamentId}`);
      await adminPage.getByLabel('Scorer').selectOption({ label: `${userC.fullName} · MEMBER` });
      await adminPage.getByRole('button', { name: 'Assign scorer', exact: true }).click();
      await expect(adminPage.getByText('Scorer assignment saved.')).toBeVisible();
    }
  });

  await test.step('Scorer C sees both assigned matches', async () => {
    await scorerPage.goto('/scorer');
    await expect(scorerPage.getByRole('link', { name: 'Open match', exact: true })).toHaveCount(2);
  });
});

test('Scorer C plays Tournament A to a decided champion, observed live by Admin and an anonymous Public viewer', async ({ browser }) => {
  test.setTimeout(150_000);
  const publicContext = await browser.newContext();
  const publicPage = await publicContext.newPage();

  // Admin stays on the Stages & draw tab to prove fixture status updates live, without
  // a manual reload, the moment the scorer commits a result (realtime reconciliation).
  await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);

  await test.step('Scorer C plays group match one point by point to completion', async () => {
    await scorerPage.goto(`/scorer/matches/${groupMatches[0]!.id}`);
    await scorerPage.getByRole('button', { name: 'Start match', exact: true }).click();
    await expect(scorerPage.getByText('Match started.')).toBeVisible();
    await scorePointsToWin(scorerPage);
  });

  await test.step('Admin sees the completed group match live, with no reload', async () => {
    await expect(adminPage.getByRole('row').filter({ hasText: 'COMPLETED' })).toHaveCount(1, { timeout: 15_000 });
  });

  await test.step('Scorer C resolves group match two by walkover', async () => {
    await scorerPage.goto(`/scorer/matches/${groupMatches[1]!.id}`);
    await confirmOutcomeDialog(scorerPage, 'Report walkover');
    await expect(scorerPage.getByRole('heading', { name: 'Final result' })).toBeVisible();
  });

  await test.step('Admin sees standings and qualification computed from real results', async () => {
    await adminPage.goto(`/admin/categories/${categoryId}?tab=standings`);
    await expect(adminPage.getByText('Qualification')).toBeVisible();
    await expect(adminPage.getByText('The domain engine produced the ordered qualifier list.')).toBeVisible();
    const standingsRows = adminPage.getByRole('row').filter({ hasText: /^1/ });
    await expect(standingsRows).toHaveCount(2);
  });

  await test.step('Admin completes the group stage and activates the knockout stage', async () => {
    await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);
    await confirmDialog(adminPage, adminPage.getByRole('button', { name: 'Complete group stage', exact: true }));
    const activateKnockout = adminPage.getByRole('button', { name: 'Activate knockout stage', exact: true });
    await expect(activateKnockout).toBeVisible();
    await confirmDialog(adminPage, activateKnockout);
    const generateBracket = adminPage.getByRole('button', { name: 'Generate bracket', exact: true });
    await expect(generateBracket).toBeVisible();
    await confirmDialog(adminPage, generateBracket);
  });

  let finalMatchId = '';
  let championName = '';
  await test.step('Resolve the generated final match through the real API', async () => {
    const stages = await stagesForCategory(adminToken, categoryId);
    const knockoutStageId = stages.find((stage) => stage.type === 'KNOCKOUT')!.id;
    const matches = await matchesForCategory(adminToken, categoryId);
    const final = matches.find((match) => match.stageId === knockoutStageId);
    expect(final).toBeDefined();
    finalMatchId = final!.id;
    const teamNames = await teamsByName(adminToken, categoryId);
    const idToName = new Map([...teamNames.entries()].map(([name, id]) => [id, name]));
    // TeamOutcome's dialog defaults to the home team selected as the one the walkover
    // is recorded against (i.e. the home team concedes), so the away team wins by default.
    championName = idToName.get(final!.awayTeamId ?? '') ?? '';
    expect(championName).not.toBe('');
  });

  await test.step('Admin assigns User C as scorer for the final', async () => {
    await adminPage.goto(`/admin/matches/${finalMatchId}?tournamentId=${tournamentId}`);
    await adminPage.getByLabel('Scorer').selectOption({ label: `${userC.fullName} · MEMBER` });
    await adminPage.getByRole('button', { name: 'Assign scorer', exact: true }).click();
    await expect(adminPage.getByText('Scorer assignment saved.')).toBeVisible();
  });

  // Admin and an anonymous Public viewer both watch the Bracket view before the final is
  // played, so the champion's later arrival with no reload is what proves realtime push.
  // Both "Champion" (the final round's placement label) and the champion team's own name
  // (already shown as a seeded bracket participant) are legitimately present before the
  // match is decided too, so the proof is the champion CARD appearing: exactly one
  // "Champion" text node (the round label) becomes two (the trophy card adds a second).
  const championText = { admin: adminPage.getByText('Champion', { exact: true }), public: publicPage.getByText('Champion', { exact: true }) };
  await adminPage.goto(`/admin/categories/${categoryId}?tab=bracket`);
  await expect(championText.admin).toHaveCount(1);
  await publicPage.goto(`/tournaments/${tournamentSlug}/category/${categoryId}/bracket`);
  await expect(championText.public).toHaveCount(1);

  await test.step('Scorer C resolves the final by walkover', async () => {
    await scorerPage.goto(`/scorer/matches/${finalMatchId}`);
    await confirmOutcomeDialog(scorerPage, 'Report walkover');
    await expect(scorerPage.getByText(`Winner: ${championName}`, { exact: false })).toBeVisible();
  });

  await test.step('Admin sees the champion live on the Bracket tab, with no reload', async () => {
    await expect(championText.admin).toHaveCount(2, { timeout: 15_000 });
    await expect(adminPage.getByText(championName, { exact: true }).first()).toBeVisible();
  });

  await test.step('An anonymous public viewer sees the champion live, with no reload', async () => {
    await expect(championText.public).toHaveCount(2, { timeout: 15_000 });
    await expect(publicPage.getByText(championName, { exact: true }).first()).toBeVisible();
  });

  await test.step('The public standings and results also reflect the finished competition', async () => {
    await publicPage.goto(`/tournaments/${tournamentSlug}/category/${categoryId}/standings`);
    await expect(publicPage.getByRole('table').first()).toBeVisible();
    await publicPage.goto(`/tournaments/${tournamentSlug}/category/${categoryId}/matches`);
    await expect(publicPage.getByText('Match details', { exact: false }).first()).toBeVisible();
  });

  await scorerContext.close();
  await publicContext.close();
});

test('Community B, created by an unrelated User D, is isolated from Community A in the admin UI', async ({ browser }) => {
  const userD = freshUser('owner-d');
  const suffix = Date.now();
  const tournamentBName = `Tournament B ${suffix}`;

  const dContext = await browser.newContext();
  const dPage = await dContext.newPage();
  let tournamentBId = '';

  await test.step('User D registers and creates Community B (no relation to Community A)', async () => {
    await register(dPage, userD);
    await createCommunity(dPage, `Community B ${suffix}`, `community-b-${suffix}`);
  });

  await test.step('User D creates Tournament B inside Community B', async () => {
    await dPage.goto('/admin/tournaments');
    await dPage.getByRole('button', { name: 'New tournament', exact: true }).click();
    const dialog = dPage.getByRole('dialog');
    await dialog.getByLabel('Name').fill(tournamentBName);
    await dialog.getByLabel('Slug').fill(`tournament-b-${suffix}`);
    await dialog.getByRole('button', { name: 'Create tournament', exact: true }).click();
    await dPage.waitForURL(/\/admin\/tournaments\/[^/]+$/);
    tournamentBId = new URL(dPage.url()).pathname.split('/').pop()!;
  });

  await test.step("Tournament B never appears in Community A's admin tournament list", async () => {
    await adminPage.goto('/admin/tournaments');
    await expect(adminPage.getByText(tournamentBName, { exact: true })).toHaveCount(0);
  });

  await test.step("Direct navigation to Tournament B's admin page is blocked while User A operates in Community A", async () => {
    await adminPage.goto(`/admin/tournaments/${tournamentBId}`);
    await expect(adminPage.getByText('Something went wrong', { exact: true })).toBeVisible();
    await expect(adminPage.getByText(tournamentBName, { exact: true })).toHaveCount(0);
  });

  await test.step("User D's own workspace shows Tournament B but nothing from Community A", async () => {
    await dPage.goto('/admin/tournaments');
    await expect(dPage.getByText(tournamentBName, { exact: true })).toBeVisible();
    await expect(dPage.getByText(tournamentSlug, { exact: true })).toHaveCount(0);
  });

  await dContext.close();
  await adminContext.close();
});
