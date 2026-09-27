import { expect, test } from '@playwright/test';

import { apiLogin, matchesForCategory, stagesForCategory } from '../api-client.js';
import { freshUser } from '../fixtures.js';
import { confirmDialog, createCommunity, inviteMember, register, registerAndAcceptInvite } from '../helpers.js';

/**
 * Focused concurrency/failure coverage that the API integration suite cannot exercise
 * because it lives entirely in the browser's Socket.IO client: connection loss and
 * recovery. HTTP and the database stay authoritative regardless of what the socket is
 * doing, so the proof here is that a client which missed an update while disconnected
 * ends up with the correct authoritative state after it reconnects — not that it never
 * disconnects. Unrelated to tenancy (MC-11): the two identities below just need a
 * valid authenticated session each, produced the same way every other identity in this
 * suite is now produced — self-registration, never a seeded role.
 */

test('scorer client recovers authoritative state after a Socket.IO disconnect', async ({ browser }) => {
  test.setTimeout(120_000);
  const suffix = Date.now();
  const owner = freshUser('reconnect-owner');
  const scorer = freshUser('reconnect-scorer');

  const adminContext = await browser.newContext();
  const scorerContext = await browser.newContext();
  const adminPage = await adminContext.newPage();

  let tournamentId = '';
  let categoryId = '';

  await test.step('Owner registers, creates a community, and builds a minimal one-match category', async () => {
    await register(adminPage, owner);
    await createCommunity(adminPage, `Reconnect Community ${suffix}`, `reconnect-community-${suffix}`);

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
    // The success toast is transient; the version badge bump is the durable proof the
    // save round-tripped through the server.
    await expect(adminPage.getByText('Version 2', { exact: true })).toBeVisible();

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
    // See the same assertion in community-lifecycle.spec.ts: the post-activation
    // refetch is correct but can take longer than the default 10s on a freshly-started
    // production server.
    await expect(adminPage.getByRole('heading', { name: 'Generated fixtures' })).toBeVisible({ timeout: 20_000 });
  });

  const scorerPage = await scorerContext.newPage();
  await test.step('Scorer is invited, registers fresh from the invite link, and joins as MEMBER', async () => {
    // The members page is reached via the "Members" link rather than a remembered id —
    // this suite never needs the community id again after this step.
    await adminPage.goto('/communities');
    await adminPage.getByRole('link', { name: 'Members', exact: true }).click();
    await adminPage.waitForURL(/\/communities\/[^/]+$/);
    const invitationLink = await inviteMember(adminPage, scorer.email, 'MEMBER');
    await registerAndAcceptInvite(scorerPage, invitationLink, scorer);
  });

  const adminToken = await apiLogin(owner.email, owner.password);
  let matchId = '';
  await test.step('Resolve the match and assign the scorer', async () => {
    const stages = await stagesForCategory(adminToken, categoryId);
    const groupStageId = stages.find((stage) => stage.type === 'GROUP')!.id;
    const matches = await matchesForCategory(adminToken, categoryId);
    matchId = matches.find((match) => match.stageId === groupStageId)!.id;
    await adminPage.goto(`/admin/matches/${matchId}?tournamentId=${tournamentId}`);
    await adminPage.getByLabel('Scorer').selectOption({ label: `${scorer.fullName} · MEMBER` });
    await adminPage.getByRole('button', { name: 'Assign scorer', exact: true }).click();
    await expect(adminPage.getByText('Scorer assignment saved.')).toBeVisible();
  });

  await test.step('Scorer connects and the socket shows connected', async () => {
    await scorerPage.goto(`/scorer/matches/${matchId}`);
    await expect(scorerPage.getByText('Live connected', { exact: true })).toBeVisible({ timeout: 15_000 });
  });

  await test.step('Network loss drops the socket', async () => {
    await scorerContext.setOffline(true);
    // A silently black-holed connection (as opposed to an explicit close) falls back to
    // Socket.IO's heartbeat to notice: up to `pingInterval + pingTimeout` (45s at the
    // library defaults, unconfigured here) in the worst case, well past the 15s this
    // assertion started with.
    await expect(scorerPage.getByText('Live disconnected', { exact: true })).toBeVisible({ timeout: 50_000 });
  });

  await test.step('The match is resolved elsewhere while the scorer is offline', async () => {
    // The assigned scorer's own client is offline, but HTTP/the database remain
    // authoritative regardless of any one client's socket state — the community's
    // OWNER (also authorized on scorer routes) can still resolve the match over plain HTTP.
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
