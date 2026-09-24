import { expect, test, type Locator, type Page } from '@playwright/test';

import { apiLogin, matchesForCategory, stagesForCategory, teamsByName, type AdminMatchRef } from '../api-client.js';
import { ADMIN_USER, SCORER_USER } from '../fixtures.js';

/**
 * Proves the complete V1 tournament lifecycle end to end through the real Admin,
 * Scorer, and Public applications, including realtime propagation: Admin builds and
 * activates a tiny two-group tournament, Scorer plays it out to a champion, and both
 * Admin and an anonymous Public viewer see the result arrive live, without a manual
 * reload, because the API published it after commit over Socket.IO.
 *
 * Scoring is configured to "first to 3, win by 1" so each set finishes in three taps
 * instead of a realistic 21-point game — this is a speed choice for the suite, not a
 * claim about real badminton scoring rules.
 */

const PLAYERS = ['Alice Anderson', 'Bob Brown', 'Cara Chen', 'Dan Diaz'];

async function login(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(/\/(admin|scorer)(\/|$|\?)/);
}

/** ConfirmAction: a trigger button opens a dialog whose own button is literally "Confirm". */
async function confirmDialog(page: Page, trigger: Locator): Promise<void> {
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** TeamOutcome (walkover/retirement): dialog defaults to the home team; its button says "Confirm outcome". */
async function confirmOutcomeDialog(page: Page, triggerName: string): Promise<void> {
  await page.getByRole('button', { name: triggerName, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirm outcome', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function scorePointsToWin(page: Page): Promise<void> {
  const homePoint = page.getByRole('button', { name: /^Point for /, exact: false }).first();
  for (let i = 0; i < 3; i += 1) await homePoint.click();
  await confirmDialog(page, page.getByRole('button', { name: 'Complete set', exact: true }));
  const completeMatch = page.getByRole('button', { name: 'Complete match', exact: true });
  if (await completeMatch.isVisible().catch(() => false)) await confirmDialog(page, completeMatch);
  await expect(page.getByRole('heading', { name: 'Final result' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('complete tournament lifecycle: admin builds it, scorer plays it, public and admin see the champion live', async ({ browser }) => {
  test.setTimeout(180_000);
  const slugSuffix = Date.now();

  const adminContext = await browser.newContext();
  const scorerContext = await browser.newContext();
  const publicContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  const scorerPage = await scorerContext.newPage();
  const publicPage = await publicContext.newPage();

  let tournamentId = '';
  let tournamentSlug = '';
  let categoryId = '';

  await test.step('Admin logs in and creates a tournament', async () => {
    await login(adminPage, ADMIN_USER.email, ADMIN_USER.password);
    await adminPage.goto('/admin/tournaments');
    await adminPage.getByRole('button', { name: 'New tournament', exact: true }).click();
    const dialog = adminPage.getByRole('dialog');
    tournamentSlug = `e2e-lifecycle-${slugSuffix}`;
    await dialog.getByLabel('Name').fill(`E2E Lifecycle ${slugSuffix}`);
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

  let groupStageId = '';
  await test.step('Admin creates the stage plan and activates the group draw', async () => {
    await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);
    await adminPage.getByRole('button', { name: 'Create stage plan', exact: true }).click();
    const activateStage = adminPage.getByRole('button', { name: 'Activate stage', exact: true });
    await expect(activateStage).toBeVisible();
    await confirmDialog(adminPage, activateStage);
    await expect(adminPage.getByRole('heading', { name: 'Groups' })).toBeVisible();
    const fixturesHeading = adminPage.getByRole('heading', { name: 'Generated fixtures' });
    await expect(fixturesHeading).toBeVisible();
    await expect(adminPage.getByRole('row').filter({ hasText: 'vs' })).toHaveCount(2);
  });

  const adminToken = await apiLogin(ADMIN_USER.email, ADMIN_USER.password);
  let groupMatches: AdminMatchRef[] = [];
  await test.step('Resolve the generated group matches through the real API', async () => {
    const stages = await stagesForCategory(adminToken, categoryId);
    groupStageId = stages.find((stage) => stage.type === 'GROUP')!.id;
    const matches = await matchesForCategory(adminToken, categoryId);
    groupMatches = matches.filter((match) => match.stageId === groupStageId);
    expect(groupMatches).toHaveLength(2);
  });

  await test.step('Admin assigns the scorer to both group matches', async () => {
    for (const match of groupMatches) {
      await adminPage.goto(`/admin/matches/${match.id}?tournamentId=${tournamentId}`);
      await adminPage.getByLabel('Scorer').selectOption({ label: `${SCORER_USER.fullName} · SCORER` });
      await adminPage.getByRole('button', { name: 'Assign scorer', exact: true }).click();
      await expect(adminPage.getByText('Scorer assignment saved.')).toBeVisible();
    }
  });

  await test.step('Scorer logs in and sees both assigned matches', async () => {
    await login(scorerPage, SCORER_USER.email, SCORER_USER.password);
    await scorerPage.goto('/scorer');
    await expect(scorerPage.getByRole('link', { name: 'Open match', exact: true })).toHaveCount(2);
  });

  // Admin stays on the Stages & draw tab to prove fixture status updates live, without
  // a manual reload, the moment the scorer commits a result (realtime reconciliation).
  await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);

  await test.step('Scorer plays group match one point by point to completion', async () => {
    await scorerPage.goto(`/scorer/matches/${groupMatches[0]!.id}`);
    await scorerPage.getByRole('button', { name: 'Start match', exact: true }).click();
    await expect(scorerPage.getByText('Match started.')).toBeVisible();
    await scorePointsToWin(scorerPage);
  });

  await test.step('Admin sees the completed group match live, with no reload', async () => {
    await expect(adminPage.getByRole('row').filter({ hasText: 'COMPLETED' })).toHaveCount(1, { timeout: 15_000 });
  });

  await test.step('Scorer resolves group match two by walkover', async () => {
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
    championName = idToName.get(final!.homeTeamId ?? '') ?? '';
    expect(championName).not.toBe('');
  });

  await test.step('Admin assigns the scorer to the final', async () => {
    await adminPage.goto(`/admin/matches/${finalMatchId}?tournamentId=${tournamentId}`);
    await adminPage.getByLabel('Scorer').selectOption({ label: `${SCORER_USER.fullName} · SCORER` });
    await adminPage.getByRole('button', { name: 'Assign scorer', exact: true }).click();
    await expect(adminPage.getByText('Scorer assignment saved.')).toBeVisible();
  });

  // Admin and an anonymous Public viewer both watch the Bracket view before the final is
  // played, so the champion's later arrival proves realtime push, not just a fresh fetch.
  await adminPage.goto(`/admin/categories/${categoryId}?tab=bracket`);
  await expect(adminPage.getByText('Champion', { exact: true })).toHaveCount(0);
  await publicPage.goto(`/tournaments/${tournamentSlug}/category/${categoryId}/bracket`);
  await expect(publicPage.getByText('Champion', { exact: true })).toHaveCount(0);

  await test.step('Scorer resolves the final by walkover', async () => {
    await scorerPage.goto(`/scorer/matches/${finalMatchId}`);
    await confirmOutcomeDialog(scorerPage, 'Report walkover');
    await expect(scorerPage.getByText(`Winner: ${championName}`, { exact: false })).toBeVisible();
  });

  await test.step('Admin sees the champion live on the Bracket tab, with no reload', async () => {
    await expect(adminPage.getByText('Champion', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(adminPage.getByText(championName, { exact: true }).first()).toBeVisible();
  });

  await test.step('An anonymous public viewer sees the champion live, with no reload', async () => {
    await expect(publicPage.getByText('Champion', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(publicPage.getByText(championName, { exact: true }).first()).toBeVisible();
  });

  await test.step('The public standings and results also reflect the finished competition', async () => {
    await publicPage.goto(`/tournaments/${tournamentSlug}/category/${categoryId}/standings`);
    await expect(publicPage.getByRole('table').first()).toBeVisible();
    await publicPage.goto(`/tournaments/${tournamentSlug}/category/${categoryId}/matches`);
    await expect(publicPage.getByText('Match details', { exact: false }).first()).toBeVisible();
  });

  await adminContext.close();
  await scorerContext.close();
  await publicContext.close();
});
