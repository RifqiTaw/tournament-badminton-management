import { expect, test, type Page } from '@playwright/test';
import type { MatchDetail } from '@tournament/contracts';
import { apiGet, apiLogin, apiSend, publicBudgetRemaining } from '../api-client.js';
import { freshUser } from '../fixtures.js';
import { confirmDialog } from '../helpers.js';

test('TEAM RELAY: admin configuration and draw, lineups, scorer checkpoints, public live result and advancement', async ({ browser }) => {
  test.setTimeout(240_000);
  const owner = freshUser('relay-owner'); const suffix = Date.now();
  await apiSend('POST', '/api/v1/auth/register', null, owner);
  const token = await apiLogin(owner.email, owner.password);
  const community = await apiSend<{ id: string }>('POST', '/api/v1/communities', token, { name: `Relay ${suffix}`, slug: `relay-${suffix}` });
  const slug = `relay-${suffix}`;
  const tournament = await apiSend<{ id: string }>('POST', '/api/v1/admin/tournaments', token, { name: 'Relay Cup', slug, communityId: community.id });
  const adminContext = await browser.newContext(); const admin = await adminContext.newPage();
  const signIn = async (page: Page, next: string) => { await page.goto(`/login?next=${encodeURIComponent(next)}`); await page.getByLabel('Email').fill(owner.email); await page.getByLabel('Kata sandi', { exact: true }).fill(owner.password); await page.getByRole('button', { name: 'Masuk', exact: true }).click(); await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000 }); };
  await signIn(admin, `/admin/tournaments/${tournament.id}/categories`);
  await admin.goto(`/admin/tournaments/${tournament.id}/categories`);
  await admin.getByRole('button', { name: 'Kategori baru' }).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByLabel('Nama', { exact: true }).fill('Estafet');
  await dialog.getByRole('combobox', { name: 'Mode kompetisi', exact: true }).selectOption('TEAM');
  await dialog.getByRole('combobox', { name: 'Jenis', exact: true }).selectOption('DOUBLES');
  await dialog.getByLabel('Ukuran skuad').fill('3');
  await dialog.getByRole('combobox', { name: 'Format beregu', exact: true }).selectOption('RELAY');
  await dialog.getByLabel('Checkpoint estafet').fill('2,4');
  await dialog.getByRole('button', { name: 'Buat kategori', exact: true }).click();
  await expect(dialog).toBeHidden();
  const [category] = await apiGet<Array<{ id: string }>>(`/api/v1/admin/tournaments/${tournament.id}/categories`, token);
  const categoryId = category!.id;
  await admin.goto(`/admin/categories/${categoryId}?tab=configuration`);
  await admin.getByRole('radio', { name: /Sistem gugur saja/ }).check();
  await admin.getByRole('button', { name: 'Simpan pengaturan', exact: true }).click();
  await expect(admin.getByText('Pengaturan disimpan.', { exact: true }).first()).toBeVisible();
  const names = new Map<string, string>();
  for (let squad = 0; squad < 4; squad++) {
    const playerIds: string[] = [];
    for (let i = 0; i < 3; i++) playerIds.push((await apiSend<{ id: string }>('POST', '/api/v1/admin/players', token, { fullName: `Relay ${squad} Player ${i}`, communityId: community.id })).id);
    const team = await apiSend<{ id: string }>('POST', `/api/v1/admin/categories/${categoryId}/teams`, token, { displayName: `Relay Squad ${squad}`, seed: squad + 1, playerIds }); names.set(team.id, `Relay Squad ${squad}`);
  }
  await apiSend('POST', `/api/v1/admin/tournaments/${tournament.id}/publish`, token, {});
  await admin.goto(`/admin/categories/${categoryId}?tab=stages`);
  await admin.getByRole('button', { name: 'Buat rencana babak', exact: true }).click();
  await confirmDialog(admin, admin.getByRole('button', { name: 'Aktifkan babak gugur', exact: true }));
  await admin.getByRole('button', { name: 'Otomatis (aturan unggulan)', exact: true }).click();
  await confirmDialog(admin, admin.getByRole('button', { name: 'Buat bagan', exact: true }));
  const fixtures = await apiGet<MatchDetail[]>(`/api/v1/admin/matches?categoryId=${categoryId}`, token);
  expect(fixtures).toHaveLength(3); expect(fixtures.every((match) => match.kind === 'SINGLE' && match.relay)).toBe(true);
  const semi = fixtures.find((match) => match.roundNumber === 1)!; const final = fixtures.find((match) => match.roundNumber === 2)!;
  const home = names.get(semi.homeTeamId!)!; const away = names.get(semi.awayTeamId!)!;
  const me = (await apiGet<{ user: { id: string } }>('/api/v1/auth/me', token)).user;
  await apiSend('POST', `/api/v1/admin/matches/${semi.id}/assign-scorer`, token, { userId: me.id });
  await admin.goto(`/admin/matches/${semi.id}`);
  const lineup = async (page: Page) => {
    const match = await apiGet<MatchDetail>(`/api/v1/admin/matches/${semi.id}`, token);
    for (const [side, name] of [['home', home], ['away', away]] as const) {
      for (let i = 0; i < 2; i++) await page.getByRole('combobox', { name: `${name} pemain ${i + 1}`, exact: true }).selectOption(match.relay!.rosters[side][i]!.id);
    }
    await page.getByRole('button', { name: 'Mulai segmen', exact: true }).click();
    await expect(page.getByRole('button', { name: `+1 ${home}`, exact: true })).toBeVisible();
  };
  await lineup(admin);
  const viewerContext = await browser.newContext(); const viewer = await viewerContext.newPage();
  const beforeBudget = await publicBudgetRemaining();
  await viewer.goto(`/tournaments/${slug}/matches/${semi.id}`);
  const publicMain = viewer.getByRole('main');
  await expect(publicMain.getByTestId('relay-home-score')).toHaveText('0');
  expect(await publicMain.getByRole('button', { name: /^\+1/ }).count()).toBe(0);
  // Reuse the owner session in a second browser context; login behavior is covered separately.
  const scorerContext = await browser.newContext({ storageState: await adminContext.storageState() }); const scorer = await scorerContext.newPage();
  await scorer.goto(`/scorer/matches/${semi.id}`);
  for (let point = 1; point <= 2; point++) {
    await scorer.getByRole('button', { name: `+1 ${home}`, exact: true }).click();
    await expect(scorer.getByTestId('relay-home-score')).toHaveText(String(point));
  }
  await expect(scorer.getByText(/Segmen 2 .* Target 4/)).toBeVisible();
  await expect(scorer.getByRole('button', { name: `+1 ${home}`, exact: true })).toHaveCount(0);
  await expect(publicMain.getByTestId('relay-home-score')).toHaveText('2', { timeout: 15000 });
  await lineup(scorer);
  for (let point = 3; point <= 4; point++) {
    await scorer.getByRole('button', { name: `+1 ${home}`, exact: true }).click();
    await expect(scorer.getByTestId('relay-home-score')).toHaveText(String(point));
  }
  await expect(scorer.getByText(`Pemenang: ${home}`)).toBeVisible();
  await expect(publicMain.getByText(`Pemenang: ${home}`)).toBeVisible({ timeout: 15000 });
  await expect(publicMain.getByTestId('relay-home-score')).toHaveText('4');
  const result = await apiGet<MatchDetail>(`/api/v1/admin/matches/${semi.id}`, token);
  expect(result.sets).toEqual([]); expect(result.relay?.state.segments).toHaveLength(2);
  const advanced = await apiGet<MatchDetail>(`/api/v1/admin/matches/${final.id}`, token);
  expect([advanced.homeTeamId, advanced.awayTeamId]).toContain(semi.homeTeamId);
  const afterBudget = await publicBudgetRemaining(); expect(beforeBudget - afterBudget).toBeLessThan(65);
  await Promise.all([adminContext.close(), viewerContext.close(), scorerContext.close()]);
});
