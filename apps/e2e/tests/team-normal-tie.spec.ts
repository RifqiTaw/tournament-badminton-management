import { expect, test, type Page } from '@playwright/test';

import { apiGet, apiLogin, apiSend, publicBudgetRemaining } from '../api-client.js';
import { freshUser } from '../fixtures.js';

/**
 * TEAM NORMAL end to end (Phase 12.6): admin → scorer → public, through the real Indonesian
 * UI. Everything upstream of the three screens under test (account, community, squads,
 * bracket) is seeded through the same API the UI calls.
 *
 * Two squads meet in a three-rubber tie (singles, doubles, singles). The home squad wins
 * rubbers 1 and 2, so rubber 3 is never needed: the proof is that the tie is decided on a
 * majority, the unplayed rubber reads "Tidak dimainkan" rather than "Dibatalkan", and a public
 * viewer sees the tie score move without reloading.
 *
 * Scoring is "first to 3, win by 1, one game" so a rubber is three taps — a speed choice for
 * the suite, not a claim about real badminton scoring.
 */

interface Match {
  id: string;
  kind: string;
  homeTeamId: string | null;
  awayTeamId: string | null;
  rubberNumber: number | null;
  status: string;
}

const owner = freshUser('team-owner');
const suffix = Date.now();
const slug = `e2e-beregu-${suffix}`;

let token = '';
let tournamentId = '';
let categoryId = '';
let tie!: Match;
let rubbers: Match[] = [];
let homeName = '';
let awayName = '';
const rosters = new Map<string, string[]>();

async function signIn(page: Page, next: string): Promise<void> {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Kata sandi', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

async function playRubberForHome(page: Page, rubberId: string): Promise<void> {
  await page.goto(`/scorer/matches/${rubberId}`);
  await page.getByRole('button', { name: 'Mulai pertandingan', exact: true }).click();
  const point = page.getByRole('button', { name: `Poin untuk ${homeName}`, exact: true });
  await expect(point).toBeVisible();
  for (let tap = 0; tap < 3; tap += 1) await point.click();
  await page.getByRole('button', { name: 'Selesaikan gim', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Ya, lanjutkan', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hasil akhir' })).toBeVisible({ timeout: 15_000 });
}

test.describe.configure({ mode: 'serial' });

test('seed: an organiser, a TEAM NORMAL category, two squads and the bracket', async () => {
  test.setTimeout(120_000);
  await apiSend('POST', '/api/v1/auth/register', null, { email: owner.email, password: owner.password, fullName: owner.fullName });
  token = await apiLogin(owner.email, owner.password);
  const community = await apiSend<{ id: string }>('POST', '/api/v1/communities', token, { name: `Komunitas Beregu ${suffix}`, slug: `komunitas-beregu-${suffix}` });
  const tournament = await apiSend<{ id: string }>('POST', '/api/v1/admin/tournaments', token, { name: `Turnamen Beregu ${suffix}`, slug, communityId: community.id });
  tournamentId = tournament.id;
  const category = await apiSend<{ id: string }>('POST', `/api/v1/admin/tournaments/${tournamentId}/categories`, token, {
    name: 'Beregu Putra', code: 'BRP', discipline: 'DOUBLES', competitionMode: 'TEAM', rosterSize: 4, minTeams: 2,
    format: 'SINGLE_ELIMINATION',
    tieRubbers: [{ discipline: 'SINGLES' }, { discipline: 'DOUBLES' }, { discipline: 'SINGLES' }],
  });
  categoryId = category.id;

  const configuration = await apiGet<{ scoring: Record<string, unknown> }>(`/api/v1/admin/categories/${categoryId}/configuration`, token);
  await apiSend('PUT', `/api/v1/admin/categories/${categoryId}/configuration`, token, {
    configuration: { ...configuration, scoring: { ...configuration.scoring, bestOf: 1, pointsToWin: 3, winBy: 1, maxPoints: 3 } },
  });

  for (const [index, name] of ['Skuad Alpha', 'Skuad Bravo'].entries()) {
    const playerIds: string[] = [];
    const prefix = index === 0 ? 'Alpha' : 'Bravo';
    for (let slot = 1; slot <= 4; slot += 1) {
      const player = await apiSend<{ id: string }>('POST', '/api/v1/admin/players', token, { fullName: `${prefix} Pemain ${slot}`, communityId: community.id });
      playerIds.push(player.id);
    }
    const team = await apiSend<{ id: string }>('POST', `/api/v1/admin/categories/${categoryId}/teams`, token, { displayName: name, seed: index + 1, playerIds });
    rosters.set(team.id, playerIds);
  }

  await apiSend('POST', `/api/v1/admin/tournaments/${tournamentId}/publish`, token, {});
  const stages = await apiSend<Array<{ id: string; type: string }>>('POST', `/api/v1/admin/categories/${categoryId}/stages`, token, {});
  const knockout = stages.find((stage) => stage.type === 'KNOCKOUT')!;
  await apiSend('POST', `/api/v1/admin/stages/${knockout.id}/activate`, token, {});
  await apiSend('POST', `/api/v1/admin/stages/${knockout.id}/bracket/generate`, token, {});

  const fixtures = await apiGet<Match[]>(`/api/v1/admin/matches?categoryId=${categoryId}`, token);
  expect(fixtures).toHaveLength(1);
  tie = fixtures[0]!;
  expect(tie.kind).toBe('TIE');
  rubbers = (await apiGet<Match[]>(`/api/v1/admin/matches?parentMatchId=${tie.id}`, token)).sort((a, b) => a.rubberNumber! - b.rubberNumber!);
  expect(rubbers).toHaveLength(3);
  const names = new Map((await apiGet<Array<{ id: string; displayName: string }>>(`/api/v1/admin/categories/${categoryId}/teams`, token)).map((team) => [team.id, team.displayName]));
  homeName = names.get(tie.homeTeamId!)!;
  awayName = names.get(tie.awayTeamId!)!;
  // The tie's scorer is the scorer of its rubbers.
  const me = (await apiGet<{ user: { id: string } }>('/api/v1/auth/me', token)).user;
  await apiSend('POST', `/api/v1/admin/matches/${tie.id}/assign-scorer`, token, { userId: me.id });
});

test('admin fields a lineup from the squad roster; scorer and public follow the tie live', async ({ browser }) => {
  test.setTimeout(180_000);
  const homeRoster = rosters.get(tie.homeTeamId!)!;
  const awayRoster = rosters.get(tie.awayTeamId!)!;

  const adminContext = await browser.newContext();
  const admin = await adminContext.newPage();
  await signIn(admin, `/admin/matches/${tie.id}?tournamentId=${tournamentId}`);

  await test.step('Admin sees the tie as a team tie with three unstarted rubbers, and no game score', async () => {
    await expect(admin.getByRole('heading', { name: `${homeName} vs ${awayName}` })).toBeVisible();
    await expect(admin.getByText('Skor partai', { exact: true })).toBeVisible();
    await expect(admin.getByText('Partai 1 · Tunggal')).toBeVisible();
    await expect(admin.getByText('Partai 2 · Ganda')).toBeVisible();
    await expect(admin.getByText('Belum dimulai')).toHaveCount(3);
    await expect(admin.getByText('Skor per gim')).toHaveCount(0);
  });

  await test.step('Admin sets rubber 1\'s lineup from the two rosters in the browser', async () => {
    const card = admin.locator('div.rounded-xl', { hasText: 'Partai 1 · Tunggal' }).first();
    await card.getByRole('button', { name: 'Atur susunan' }).click();
    const homePrefix = homeName.replace('Skuad ', '');
    const awayPrefix = awayName.replace('Skuad ', '');
    await card.getByLabel('Kandang · pemain 1').selectOption({ label: `${homePrefix} Pemain 1` });
    await card.getByLabel('Tamu · pemain 1').selectOption({ label: `${awayPrefix} Pemain 1` });
    await card.getByRole('button', { name: 'Simpan susunan' }).click();
    await expect(card.getByText(`${homePrefix} Pemain 1`)).toBeVisible();
    await expect(admin.getByText(/Susunan pemain terisi 1 dari 3 partai/)).toBeVisible();
  });

  // The other two lineups are seeded: the form is proven above.
  await apiSend('PUT', `/api/v1/admin/matches/${rubbers[1]!.id}/lineup`, token, { homePlayerIds: [homeRoster[1]!, homeRoster[2]!], awayPlayerIds: [awayRoster[1]!, awayRoster[2]!] });
  await apiSend('PUT', `/api/v1/admin/matches/${rubbers[2]!.id}/lineup`, token, { homePlayerIds: [homeRoster[3]!], awayPlayerIds: [awayRoster[3]!] });
  await expect(admin.getByText(/Susunan pemain terisi 3 dari 3 partai/)).toBeVisible({ timeout: 15_000 });

  const publicContext = await browser.newContext();
  const viewer = await publicContext.newPage();
  const scoreboard = (home: number, away: number) => viewer.getByRole('status', { name: `Skor partai: ${homeName} ${home}, ${awayName} ${away}` });
  const budgetBefore = await publicBudgetRemaining();
  await viewer.goto(`/tournaments/${slug}/matches/${tie.id}`);
  await test.step('A public viewer sees the tie at 0–0 partai with its three rubbers', async () => {
    await expect(scoreboard(0, 0)).toBeVisible();
    await expect(viewer.getByRole('main').getByText('Tim yang lebih dulu menang 2 partai memenangkan pertandingan.')).toBeVisible();
    await expect(viewer.getByRole('main').getByText('Partai 2 · Ganda')).toBeVisible();
    await expect(viewer.getByRole('main').getByText('Gim dimenangkan')).toHaveCount(0);
  });

  const scorerContext = await browser.newContext();
  const scorer = await scorerContext.newPage();
  await signIn(scorer, '/scorer');
  await test.step('The scorer sees the rubbers with their tie context, and not the tie itself', async () => {
    await scorer.goto('/scorer');
    await expect(scorer.getByRole('link', { name: 'Buka pertandingan', exact: true })).toHaveCount(3);
    await expect(scorer.getByText('Skor partai beregu', { exact: false })).toHaveCount(3);
    await expect(scorer.getByText(/Partai 2 · Ganda/)).toBeVisible();
  });

  await test.step('The scorer plays rubber 1; the public tie score moves to 1–0 with no reload', async () => {
    await playRubberForHome(scorer, rubbers[0]!.id);
    await expect(scoreboard(1, 0)).toBeVisible({ timeout: 15_000 });
    await expect(admin.getByText('1–0').first()).toBeVisible({ timeout: 15_000 });
  });

  await test.step('The scorer plays rubber 2; the tie is decided on a majority and rubber 3 is not needed', async () => {
    await scorer.goto(`/scorer/matches/${rubbers[1]!.id}`);
    await expect(scorer.getByLabel('Skor partai beregu')).toContainText('1–0');
    await scorer.getByRole('button', { name: 'Mulai pertandingan', exact: true }).click();
    const point = scorer.getByRole('button', { name: `Poin untuk ${homeName}`, exact: true });
    await expect(point).toBeVisible();
    for (let tap = 0; tap < 3; tap += 1) await point.click();
    await scorer.getByRole('button', { name: 'Selesaikan gim', exact: true }).click();
    await scorer.getByRole('dialog').getByRole('button', { name: 'Ya, lanjutkan', exact: true }).click();
    await expect(scorer.getByRole('heading', { name: 'Hasil akhir' })).toBeVisible({ timeout: 15_000 });

    await expect(scoreboard(2, 0)).toBeVisible({ timeout: 15_000 });
    await expect(viewer.getByRole('main').getByText(`Pemenang: ${homeName}.`)).toBeVisible();
    await expect(viewer.getByRole('main').getByText('Tidak dimainkan')).toBeVisible();
    await expect(viewer.getByRole('main').getByText('Dibatalkan')).toHaveCount(0);
  });

  await test.step('Admin sees the decided tie and its unplayed rubber, without reloading', async () => {
    await expect(admin.getByText('Tidak dimainkan')).toBeVisible({ timeout: 15_000 });
    await expect(admin.getByText(/Pemenang beregu sudah ditentukan/).first()).toBeVisible();
    await expect(admin.getByRole('button', { name: /susunan/ })).toHaveCount(0);
  });

  await test.step('The unplayed rubber is closed to the scorer, and the bracket shows the tie as partai won', async () => {
    await scorer.goto(`/scorer/matches/${rubbers[2]!.id}`);
    await expect(scorer.getByText('Pemenang beregu sudah ditentukan, jadi partai ini tidak perlu dimainkan.')).toBeVisible();
    await expect(scorer.getByRole('button', { name: 'Mulai pertandingan', exact: true })).toHaveCount(0);
    await viewer.goto(`/tournaments/${slug}/category/${categoryId}/bracket`);
    await expect(viewer.getByRole('main').getByText('Beregu · skor partai').first()).toBeVisible();
    await expect(viewer.getByRole('main').getByText('Juara', { exact: true }).first()).toBeVisible();
    await expect(viewer.getByRole('main').getByText(homeName, { exact: true }).first()).toBeVisible();
  });

  await test.step('Watching a whole tie live leaves most of the public API budget unspent', async () => {
    // A tie page refetches several resources per refresh and category events arrive with every
    // point: unthrottled, this flow ran the 120-a-minute budget dry and crashed the page.
    const budgetAfter = await publicBudgetRemaining();
    console.log(`public API budget: ${budgetBefore} before the viewer, ${budgetAfter} after the tie was decided`);
    expect(budgetAfter).toBeGreaterThanOrEqual(30);
  });

  await adminContext.close();
  await publicContext.close();
  await scorerContext.close();
});
