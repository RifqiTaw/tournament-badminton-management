// One-off raw-script runner that executes the exact same flow as
// tests/tournament-lifecycle.spec.ts, bypassing only the `playwright test` CLI runner
// (which hangs in this session's shell — proven unrelated to the app: a raw
// chromium.launch() + navigate completes in under a second). Servers and the database
// must already be prepared (global-setup equivalent) before running this.
import { chromium, expect } from '@playwright/test';

import { apiLogin, matchesForCategory, stagesForCategory, teamsByName } from './api-client.js';
import { ADMIN_USER, SCORER_USER, WEB_ORIGIN } from './fixtures.js';

const PLAYERS = ['Alice Anderson', 'Bob Brown', 'Cara Chen', 'Dan Diaz'];

async function login(page, email, password) {
  await page.addInitScript(() => {
    const nativeFetch = window.fetch;
    window.__fetchLog = [];
    window.fetch = async (...args) => {
      window.__fetchLog.push(`CALL ${JSON.stringify(args[0])}`);
      try {
        const res = await nativeFetch(...args);
        const clone = res.clone();
        let bodyText = '';
        try { bodyText = await clone.text(); } catch {}
        window.__fetchLog.push(`RESULT ${res.status} ${bodyText.slice(0, 500)}`);
        return res;
      } catch (error) {
        window.__fetchLog.push(`THROW ${String(error)}`);
        throw error;
      }
    };
  });
  page.on('pageerror', (err) => console.log('PAGEERROR', err.message, err.stack));
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  try {
    await page.waitForURL(/\/(admin|scorer)(\/|$|\?)/, { timeout: 20000 });
  } catch (error) {
    console.log('LOGIN FAILED, current url:', page.url());
    console.log('LOGIN FAILED, form html:', await page.locator('form').first().innerHTML().catch((e) => String(e)));
    console.log('LOGIN FAILED, fetch log:', await page.evaluate(() => window.__fetchLog).catch((e) => String(e)));
    throw error;
  }
}

async function confirmDialog(page, trigger) {
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function confirmOutcomeDialog(page, triggerName) {
  await page.getByRole('button', { name: triggerName, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirm outcome', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function scorePointsToWin(page) {
  const homePoint = page.getByRole('button', { name: /^Point for /, exact: false }).first();
  for (let i = 0; i < 3; i += 1) await homePoint.click();
  await confirmDialog(page, page.getByRole('button', { name: 'Complete set', exact: true }));
  const completeMatch = page.getByRole('button', { name: 'Complete match', exact: true });
  if (await completeMatch.isVisible().catch(() => false)) await confirmDialog(page, completeMatch);
  await expect(page.getByRole('heading', { name: 'Final result' })).toBeVisible();
}

function step(name) {
  console.log(`\n=== ${name} ===`);
}

async function main() {
  const browser = await chromium.launch();
  const slugSuffix = Date.now();

  const adminContext = await browser.newContext({ baseURL: WEB_ORIGIN });
  const scorerContext = await browser.newContext({ baseURL: WEB_ORIGIN });
  const publicContext = await browser.newContext({ baseURL: WEB_ORIGIN });
  const adminPage = await adminContext.newPage();
  const scorerPage = await scorerContext.newPage();
  const publicPage = await publicContext.newPage();

  let tournamentId = '';
  let tournamentSlug = '';
  let categoryId = '';

  step('Admin logs in and creates a tournament');
  await login(adminPage, ADMIN_USER.email, ADMIN_USER.password);
  await adminPage.goto('/admin/tournaments');
  await adminPage.getByRole('button', { name: 'New tournament', exact: true }).click();
  let dialog = adminPage.getByRole('dialog');
  tournamentSlug = `e2e-lifecycle-${slugSuffix}`;
  await dialog.getByLabel('Name').fill(`E2E Lifecycle ${slugSuffix}`);
  await dialog.getByLabel('Slug').fill(tournamentSlug);
  await dialog.getByRole('button', { name: 'Create tournament', exact: true }).click();
  await adminPage.waitForURL(/\/admin\/tournaments\/[^/]+$/);
  tournamentId = new URL(adminPage.url()).pathname.split('/').pop();
  console.log('tournamentId', tournamentId);

  step('Admin creates a category');
  await adminPage.goto(`/admin/tournaments/${tournamentId}/categories`);
  await adminPage.getByRole('button', { name: 'New category', exact: true }).click();
  dialog = adminPage.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Singles');
  await dialog.getByLabel('Minimum teams').fill('4');
  await dialog.getByRole('button', { name: 'Create category', exact: true }).click();
  await expect(adminPage.getByRole('dialog')).toBeHidden();
  await adminPage.getByRole('link', { name: 'Open category', exact: true }).click();
  await adminPage.waitForURL(/\/admin\/categories\/[^/?]+/);
  categoryId = new URL(adminPage.url()).pathname.split('/').pop();
  console.log('categoryId', categoryId);

  step('Admin configures a fast, deterministic two-group format');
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
  await expect(adminPage.getByText('Version 2', { exact: true })).toBeVisible();

  step('Admin opens registration');
  await adminPage.goto(`/admin/tournaments/${tournamentId}`);
  await confirmDialog(adminPage, adminPage.getByRole('button', { name: 'Publish', exact: true }));
  await expect(adminPage.getByText('REGISTRATION OPEN', { exact: false })).toBeVisible();

  step('Admin creates four players');
  await adminPage.goto('/admin/players');
  for (const fullName of PLAYERS) {
    await adminPage.getByRole('button', { name: 'New player', exact: true }).click();
    dialog = adminPage.getByRole('dialog');
    await dialog.getByLabel('Full name').fill(fullName);
    await dialog.getByRole('button', { name: 'Save player', exact: true }).click();
    await expect(adminPage.getByRole('dialog')).toBeHidden();
  }

  step('Admin registers and confirms each player, materializing a team');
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

  step('Admin creates the stage plan and activates the group draw');
  let groupStageId = '';
  await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);
  await adminPage.getByRole('button', { name: 'Create stage plan', exact: true }).click();
  const activateStage = adminPage.getByRole('button', { name: 'Activate stage', exact: true });
  await expect(activateStage).toBeVisible();
  await confirmDialog(adminPage, activateStage);
  await expect(adminPage.getByRole('heading', { name: 'Groups' })).toBeVisible();
  await expect(adminPage.getByRole('heading', { name: 'Generated fixtures' })).toBeVisible();
  await expect(adminPage.getByRole('row').filter({ hasText: 'vs' })).toHaveCount(2);

  step('Resolve the generated group matches through the real API');
  const adminToken = await apiLogin(ADMIN_USER.email, ADMIN_USER.password);
  const stages1 = await stagesForCategory(adminToken, categoryId);
  groupStageId = stages1.find((stage) => stage.type === 'GROUP').id;
  const matches1 = await matchesForCategory(adminToken, categoryId);
  const groupMatches = matches1.filter((match) => match.stageId === groupStageId);
  console.log('groupMatches', groupMatches.map((m) => m.id));
  if (groupMatches.length !== 2) throw new Error(`expected 2 group matches, got ${groupMatches.length}`);

  step('Admin assigns the scorer to both group matches');
  for (const match of groupMatches) {
    await adminPage.goto(`/admin/matches/${match.id}?tournamentId=${tournamentId}`);
    await adminPage.getByLabel('Scorer').selectOption({ label: `${SCORER_USER.fullName} · SCORER` });
    await adminPage.getByRole('button', { name: 'Assign scorer', exact: true }).click();
    await expect(adminPage.getByText('Scorer assignment saved.')).toBeVisible();
  }

  step('Scorer logs in and sees both assigned matches');
  await login(scorerPage, SCORER_USER.email, SCORER_USER.password);
  await scorerPage.goto('/scorer');
  await expect(scorerPage.getByRole('link', { name: 'Open match', exact: true })).toHaveCount(2);

  await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);

  step('Scorer plays group match one point by point to completion');
  await scorerPage.goto(`/scorer/matches/${groupMatches[0].id}`);
  await scorerPage.getByRole('button', { name: 'Start match', exact: true }).click();
  await expect(scorerPage.getByText('Match started.')).toBeVisible();
  await scorePointsToWin(scorerPage);

  step('Admin sees the completed group match live, with no reload');
  await expect(adminPage.getByRole('row').filter({ hasText: 'COMPLETED' })).toHaveCount(1, { timeout: 15000 });

  step('Scorer resolves group match two by walkover');
  await scorerPage.goto(`/scorer/matches/${groupMatches[1].id}`);
  await confirmOutcomeDialog(scorerPage, 'Report walkover');
  await expect(scorerPage.getByRole('heading', { name: 'Final result' })).toBeVisible();

  step('Admin sees standings and qualification computed from real results');
  await adminPage.goto(`/admin/categories/${categoryId}?tab=standings`);
  await expect(adminPage.getByText('Qualification')).toBeVisible();
  await expect(adminPage.getByText('The domain engine produced the ordered qualifier list.')).toBeVisible();

  step('Admin completes the group stage and activates the knockout stage');
  await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);
  await confirmDialog(adminPage, adminPage.getByRole('button', { name: 'Complete group stage', exact: true }));
  const activateKnockout = adminPage.getByRole('button', { name: 'Activate knockout stage', exact: true });
  await expect(activateKnockout).toBeVisible();
  await confirmDialog(adminPage, activateKnockout);
  const generateBracket = adminPage.getByRole('button', { name: 'Generate bracket', exact: true });
  await expect(generateBracket).toBeVisible();
  await confirmDialog(adminPage, generateBracket);

  step('Resolve the generated final match through the real API');
  const stages2 = await stagesForCategory(adminToken, categoryId);
  const knockoutStageId = stages2.find((stage) => stage.type === 'KNOCKOUT').id;
  const matches2 = await matchesForCategory(adminToken, categoryId);
  const final = matches2.find((match) => match.stageId === knockoutStageId);
  if (!final) throw new Error('final match not found');
  const finalMatchId = final.id;
  const teamNames = await teamsByName(adminToken, categoryId);
  const idToName = new Map([...teamNames.entries()].map(([name, id]) => [id, name]));
  const championName = idToName.get(final.homeTeamId ?? '') ?? '';
  console.log('finalMatchId', finalMatchId, 'championName', championName);
  if (!championName) throw new Error('champion name not resolved');

  step('Admin assigns the scorer to the final');
  await adminPage.goto(`/admin/matches/${finalMatchId}?tournamentId=${tournamentId}`);
  await adminPage.getByLabel('Scorer').selectOption({ label: `${SCORER_USER.fullName} · SCORER` });
  await adminPage.getByRole('button', { name: 'Assign scorer', exact: true }).click();
  await expect(adminPage.getByText('Scorer assignment saved.')).toBeVisible();

  await adminPage.goto(`/admin/categories/${categoryId}?tab=bracket`);
  await expect(adminPage.getByText('Champion', { exact: true })).toHaveCount(0);
  await publicPage.goto(`/tournaments/${tournamentSlug}/category/${categoryId}/bracket`);
  await expect(publicPage.getByText('Champion', { exact: true })).toHaveCount(0);

  step('Scorer resolves the final by walkover');
  await scorerPage.goto(`/scorer/matches/${finalMatchId}`);
  await confirmOutcomeDialog(scorerPage, 'Report walkover');
  await expect(scorerPage.getByText(`Winner: ${championName}`, { exact: false })).toBeVisible();

  step('Admin sees the champion live on the Bracket tab, with no reload');
  await expect(adminPage.getByText('Champion', { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(adminPage.getByText(championName, { exact: true }).first()).toBeVisible();

  step('An anonymous public viewer sees the champion live, with no reload');
  await expect(publicPage.getByText('Champion', { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(publicPage.getByText(championName, { exact: true }).first()).toBeVisible();

  step('The public standings and results also reflect the finished competition');
  await publicPage.goto(`/tournaments/${tournamentSlug}/category/${categoryId}/standings`);
  await expect(publicPage.getByRole('table').first()).toBeVisible();
  await publicPage.goto(`/tournaments/${tournamentSlug}/category/${categoryId}/matches`);
  await expect(publicPage.getByText('Match details', { exact: false }).first()).toBeVisible();

  await browser.close();
  console.log('\n=== ALL STEPS PASSED ===');
}

main().catch((error) => {
  console.error('LIFECYCLE SCRIPT FAILED', error);
  process.exit(1);
});
