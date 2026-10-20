import { expect, test } from '@playwright/test';

import { apiLogin, matchesForCategory, stagesForCategory } from '../api-client.js';
import { freshUser } from '../fixtures.js';
import { activateGroupStageWithRandomDraw, confirmDialog, createCommunity, createMasterPlayer, inviteMember, register, registerAndAcceptInvite, selectDirectoryPlayer } from '../helpers.js';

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
    await adminPage.getByRole('button', { name: 'Turnamen baru', exact: true }).click();
    let dialog = adminPage.getByRole('dialog');
    await dialog.getByLabel('Nama').fill(`E2E Reconnect ${suffix}`);
    await dialog.getByLabel('Alamat (slug)').fill(`e2e-reconnect-${suffix}`);
    await dialog.getByRole('button', { name: 'Buat turnamen', exact: true }).click();
    await adminPage.waitForURL(/\/admin\/tournaments\/[^/]+$/);
    tournamentId = new URL(adminPage.url()).pathname.split('/').pop()!;

    await adminPage.goto(`/admin/tournaments/${tournamentId}/categories`);
    await adminPage.getByRole('button', { name: 'Kategori baru', exact: true }).click();
    dialog = adminPage.getByRole('dialog');
    await dialog.getByLabel('Nama').fill('Singles');
    await dialog.getByLabel('Minimal tim').fill('2');
    await dialog.getByRole('button', { name: 'Buat kategori', exact: true }).click();
    await expect(adminPage.getByRole('dialog')).toBeHidden();
    await adminPage.getByRole('link', { name: 'Pilih format', exact: true }).click();
    await adminPage.waitForURL(/\/admin\/categories\/[^/?]+/);
    categoryId = new URL(adminPage.url()).pathname.split('/').pop()!;

    await adminPage.goto(`/admin/categories/${categoryId}?tab=configuration`);
    // A category starts without a format: the organiser picks one before any rule appears.
    await adminPage.getByRole('radio', { name: /Fase grup \+ sistem gugur/ }).check();
    const groupStage = adminPage.getByRole('group', { name: /^Fase grup/ });
    await groupStage.getByLabel('Jumlah grup', { exact: true }).fill('1');
    await groupStage.getByLabel('Tim per grup', { exact: true }).fill('2');
    await adminPage.getByRole('button', { name: 'Simpan pengaturan', exact: true }).click();
    // The success toast is transient; the version badge bump is the durable proof the
    // save round-tripped through the server.
    await expect(adminPage.getByText('Versi 2', { exact: true })).toBeVisible();

    await adminPage.goto('/admin/players');
    for (const fullName of ['Reconnect One', 'Reconnect Two']) await createMasterPlayer(adminPage, fullName);

    await adminPage.goto(`/admin/categories/${categoryId}?tab=registrations`);
    for (const fullName of ['Reconnect One', 'Reconnect Two']) {
      await selectDirectoryPlayer(adminPage, 'Pemain 1', fullName);
      await adminPage.getByRole('button', { name: 'Tambah pendaftaran', exact: true }).click();
      const row = adminPage.getByRole('row', { name: new RegExp(fullName) });
      await confirmDialog(adminPage, row.getByRole('button', { name: 'Konfirmasi', exact: true }));
    }

    await adminPage.goto(`/admin/categories/${categoryId}?tab=stages`);
    await adminPage.getByRole('button', { name: 'Buat rencana babak', exact: true }).click();
    await activateGroupStageWithRandomDraw(adminPage);
    // See the same assertion in community-lifecycle.spec.ts: the post-activation
    // refetch is correct but can take longer than the default 10s on a freshly-started
    // production server.
    await expect(adminPage.getByRole('heading', { name: 'Jadwal pertandingan' })).toBeVisible({ timeout: 20_000 });
  });

  const scorerPage = await scorerContext.newPage();
  await test.step('Scorer is invited, registers fresh from the invite link, and joins as MEMBER', async () => {
    // The members page is reached via the "Members" link rather than a remembered id —
    // this suite never needs the community id again after this step.
    await adminPage.goto('/communities');
    await adminPage.getByRole('link', { name: 'Anggota', exact: true }).click();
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
    await adminPage.getByRole('combobox', { name: 'Pencatat skor', exact: true }).selectOption({ label: `${scorer.fullName} · Anggota` });
    await adminPage.getByRole('button', { name: 'Simpan pencatat skor', exact: true }).click();
    await expect(adminPage.getByText('Pencatat skor disimpan.')).toBeVisible();
  });

  await test.step('Scorer connects and the socket shows connected', async () => {
    await scorerPage.goto(`/scorer/matches/${matchId}`);
    await expect(scorerPage.getByText('Live tersambung', { exact: true })).toBeVisible({ timeout: 15_000 });
  });

  await test.step('Network loss drops the socket', async () => {
    await scorerContext.setOffline(true);
    // A silently black-holed connection (as opposed to an explicit close) falls back to
    // Socket.IO's heartbeat to notice: up to `pingInterval + pingTimeout` (45s at the
    // library defaults, unconfigured here) in the worst case, well past the 15s this
    // assertion started with.
    await expect(scorerPage.getByText('Live terputus', { exact: true })).toBeVisible({ timeout: 50_000 });
  });

  await test.step('The match is resolved elsewhere while the scorer is offline', async () => {
    // The assigned scorer's own client is offline, but HTTP/the database remain
    // authoritative regardless of any one client's socket state — the community's
    // OWNER (also authorized on scorer routes) can still resolve the match over plain HTTP.
    await adminPage.goto(`/scorer/matches/${matchId}`);
    await adminPage.getByRole('button', { name: 'Catat walkover', exact: true }).click();
    const dialog = adminPage.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Konfirmasi hasil', exact: true }).click();
    await expect(adminPage.getByRole('heading', { name: 'Hasil akhir' })).toBeVisible();
  });

  await test.step('Reconnecting recovers the authoritative result without a manual reload', async () => {
    await scorerContext.setOffline(false);
    await expect(scorerPage.getByText('Live tersambung', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(scorerPage.getByRole('heading', { name: 'Hasil akhir' })).toBeVisible({ timeout: 15_000 });
  });

  await adminContext.close();
  await scorerContext.close();
});
