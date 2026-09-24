import { expect, test, type Locator, type Page } from '@playwright/test';

import { apiLogin, matchesForCategory, stagesForCategory } from '../api-client.js';
import { ADMIN_USER, SCORER_USER } from '../fixtures.js';

/**
 * Focused concurrency/failure coverage that the API integration suite cannot exercise
 * because it lives entirely in the browser's Socket.IO client: connection loss and
 * recovery. HTTP and the database stay authoritative regardless of what the socket is
 * doing, so the proof here is that a client which missed an update while disconnected
 * ends up with the correct authoritative state after it reconnects — not that it never
 * disconnects.
 */

async function login(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(/\/(admin|scorer)(\/|$|\?)/);
}

async function confirmDialog(page: Page, trigger: Locator): Promise<void> {
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(dialog).toBeHidden();
}

test('scorer client recovers authoritative state after a Socket.IO disconnect', async ({ browser }) => {
  test.setTimeout(120_000);
  const suffix = Date.now();

  const adminContext = await browser.newContext();
  const scorerContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  const scorerPage = await scorerContext.newPage();

  let tournamentId = '';
  let categoryId = '';

  await test.step('Admin builds a minimal one-match category', async () => {
    await login(adminPage, ADMIN_USER.email, ADMIN_USER.password);
    await adminPage.goto('/admin/tournaments');
    await adminPage.getByRole('button', { name: 'New tournament', exact: true }).click();
    let dialog = adminPage.getByRole('dialog');
    await dialog.getByLabel('Name').fill(`E2E Reconnect ${suffix}`);
    await dialog.getByLabel('Slug').fill(`e2e-reconnect-${suffix}`);
    await dialog.getByRole('button', { name: 'Create tournament', exact: true }).click();
    await adminPage.waitForURL(/\/admin\/tournaments\/[^/]+$/);
    tournamentId = new URL(adminPage.url()).pathname.split('/').pop()!;

    await adminPage.goto(`/admin/tournaments/${tournamentId}/categories`);
    await adminPage.getByRole('button', { name: 'New category', exact: true }).click();
    dialog = adminPage.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Singles');
    await dialog.getByLabel('Minimum teams').fill('2');
    await dialog.getByRole('button', { name: 'Create category', exact: true }).click();
    await expect(adminPage.getByRole('dialog')).toBeHidden();
    await adminPage.getByRole('link', { name: 'Open category', exact: true }).click();
    await adminPage.waitForURL(/\/admin\/categories\/[^/?]+/);
    categoryId = new URL(adminPage.url()).pathname.split('/').pop()!;

    await adminPage.goto(`/admin/categories/${categoryId}?tab=configuration`);
    const groupStage = adminPage.getByRole('group', { name: /Group stage/ });
    await groupStage.getByLabel('Group count').fill('1');
    await groupStage.getByLabel('Teams per group').fill('2');
    await adminPage.getByRole('button', { name: 'Save configuration', exact: true }).click();
    await expect(adminPage.getByText('Configuration saved.')).toBeVisible();

    await adminPage.goto('/admin/players');
    for (const fullName of ['Reconnect One', 'Reconnect Two']) {
      await adminPage.getByRole('button', { name: 'New player', exact: true }).click();
      dialog = adminPage.getByRole('dialog');
      await dialog.getByLabel('Full name').fill(fullName);
      await dialog.getByRole('button', { name: 'Save player', exact: true }).click();
      await expect(adminPage.getByRole('dialog')).toBeHidden();
    }

    await adminPage.goto(`/admin/categories/${categoryId}?tab=registrations`);
    for (const fullName of ['Reconnect One', 'Reconnect Two']) {
      await adminPage.getByLabel('Player one').selectOption({ label: fullName });
      await adminPage.getByRole('button', { name: 'Add registration', exact: true }).click();
      const row = adminPage.getByRole('row', { name: new RegExp(fullName) });
      await confirmDialog(adminPage, row.getByRole('button', { name: 'Confirm', exact: true }));
    }

    await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);
    await adminPage.getByRole('button', { name: 'Create stage plan', exact: true }).click();
    const activateStage = adminPage.getByRole('button', { name: 'Activate stage', exact: true });
    await expect(activateStage).toBeVisible();
    await confirmDialog(adminPage, activateStage);
    await expect(adminPage.getByRole('heading', { name: 'Generated fixtures' })).toBeVisible();
  });

  const adminToken = await apiLogin(ADMIN_USER.email, ADMIN_USER.password);
  let matchId = '';
  await test.step('Resolve the match and assign the scorer', async () => {
    const stages = await stagesForCategory(adminToken, categoryId);
    const groupStageId = stages.find((stage) => stage.type === 'GROUP')!.id;
    const matches = await matchesForCategory(adminToken, categoryId);
    matchId = matches.find((match) => match.stageId === groupStageId)!.id;
    await adminPage.goto(`/admin/matches/${matchId}?tournamentId=${tournamentId}`);
    await adminPage.getByLabel('Scorer').selectOption({ label: `${SCORER_USER.fullName} · SCORER` });
    await adminPage.getByRole('button', { name: 'Assign scorer', exact: true }).click();
    await expect(adminPage.getByText('Scorer assignment saved.')).toBeVisible();
  });

  await test.step('Scorer connects and the socket shows connected', async () => {
    await login(scorerPage, SCORER_USER.email, SCORER_USER.password);
    await scorerPage.goto(`/scorer/matches/${matchId}`);
    await expect(scorerPage.getByText('Live connected', { exact: true })).toBeVisible({ timeout: 15_000 });
  });

  await test.step('Network loss drops the socket', async () => {
    await scorerContext.setOffline(true);
    await expect(scorerPage.getByText('Live disconnected', { exact: true })).toBeVisible({ timeout: 15_000 });
  });

  await test.step('The match is resolved elsewhere while the scorer is offline', async () => {
    // The assigned scorer's own client is offline, but HTTP/the database remain
    // authoritative regardless of any one client's socket state — an admin (who is
    // also authorized on scorer routes) can still resolve the match over plain HTTP.
    await adminPage.goto(`/scorer/matches/${matchId}`);
    await adminPage.getByRole('button', { name: 'Report walkover', exact: true }).click();
    const dialog = adminPage.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Confirm outcome', exact: true }).click();
    await expect(adminPage.getByRole('heading', { name: 'Final result' })).toBeVisible();
  });

  await test.step('Reconnecting recovers the authoritative result without a manual reload', async () => {
    await scorerContext.setOffline(false);
    await expect(scorerPage.getByText('Live connected', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(scorerPage.getByRole('heading', { name: 'Final result' })).toBeVisible({ timeout: 15_000 });
  });

  await adminContext.close();
  await scorerContext.close();
});
