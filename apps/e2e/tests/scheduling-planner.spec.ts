import { expect, test, type Page } from '@playwright/test';

import { apiGet, apiSend } from '../api-client.js';
import { API_ORIGIN, freshUser } from '../fixtures.js';

/**
 * Phase S5: the admin scheduling planner, end to end against the real API and database.
 * Setup goes through the API (a four-player knockout: two semi-finals and a final);
 * everything the planner does goes through the UI.
 */

interface World { token: string; refreshCookie: { name: string; value: string; path: string }; owner: ReturnType<typeof freshUser>; tournamentId: string; slug: string; matchIds: string[] }

/**
 * Registers through the API and keeps both halves of the session it returns: the access
 * token for setup calls and the refresh cookie for the browser. No login request is
 * spent, so this spec never competes with the others for the login rate limit (5).
 */
async function registerWithSession(owner: ReturnType<typeof freshUser>) {
  const response = await fetch(`${API_ORIGIN}/api/v1/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(owner) });
  if (!response.ok) throw new Error(`register failed: ${response.status} ${await response.text()}`);
  const token = ((await response.json()) as { data: { accessToken: string } }).data.accessToken;
  const header = response.headers.getSetCookie().find((cookie) => cookie.startsWith('refresh_token='));
  if (header === undefined) throw new Error('register did not set a refresh cookie');
  const [pair, ...attributes] = header.split(';').map((part) => part.trim());
  const path = attributes.find((attribute) => attribute.toLowerCase().startsWith('path='))?.slice(5) ?? '/';
  return { token, refreshCookie: { name: 'refresh_token', value: pair!.slice('refresh_token='.length), path } };
}

/** Tomorrow's date at the venue (Asia/Jakarta), for a session that is always in the future. */
function tomorrowInJakarta(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 24 * 3_600_000));
  return parts;
}

async function knockoutWorld(label: string): Promise<World> {
  const owner = freshUser(label);
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const { token, refreshCookie } = await registerWithSession(owner);
  const community = await apiSend<{ id: string }>('POST', '/api/v1/communities', token, { name: `Jadwal ${suffix}`, slug: `jadwal-${suffix}` });
  const slug = `jadwal-${suffix}`;
  const tournament = await apiSend<{ id: string }>('POST', '/api/v1/admin/tournaments', token, { name: 'Jadwal Open', slug, communityId: community.id });
  for (const name of ['Lapangan 1', 'Lapangan 2']) await apiSend('POST', `/api/v1/admin/tournaments/${tournament.id}/courts`, token, { name });
  const category = await apiSend<{ id: string }>('POST', `/api/v1/admin/tournaments/${tournament.id}/categories`, token, { name: 'Tunggal Putra', code: 'TP', discipline: 'SINGLES', format: 'SINGLE_ELIMINATION', minTeams: 2 });
  for (let seed = 1; seed <= 4; seed++) {
    const player = await apiSend<{ id: string }>('POST', '/api/v1/admin/players', token, { fullName: `Pemain ${seed} ${suffix}`, communityId: community.id });
    // Individual entries: a registration, confirmed into a team, then seeded.
    const registration = await apiSend<{ id: string }>('POST', `/api/v1/admin/categories/${category.id}/registrations`, token, { playerOneId: player.id });
    const confirmed = await apiSend<{ teamId: string }>('POST', `/api/v1/admin/registrations/${registration.id}/confirm`, token, { teamDisplayName: `Unggulan ${seed}` });
    await apiSend('PATCH', `/api/v1/admin/teams/${confirmed.teamId}`, token, { seed });
  }
  await apiSend('POST', `/api/v1/admin/tournaments/${tournament.id}/publish`, token, {});
  const stages = await apiSend<Array<{ id: string; type: string }>>('POST', `/api/v1/admin/categories/${category.id}/stages`, token, {});
  const knockout = stages.find((stage) => stage.type === 'KNOCKOUT')!;
  await apiSend('POST', `/api/v1/admin/stages/${knockout.id}/activate`, token, {});
  await apiSend('POST', `/api/v1/admin/stages/${knockout.id}/bracket/generate`, token, {});
  const matches = await apiGet<Array<{ id: string }>>(`/api/v1/admin/matches?categoryId=${category.id}`, token);
  expect(matches).toHaveLength(3);
  return { token, refreshCookie, owner, tournamentId: tournament.id, slug, matchIds: matches.map((match) => match.id) };
}

/** Hands the registration's session to the browser (cookies are per host, not port). */
async function signIn(page: Page, world: World, next: string) {
  await page.context().addCookies([{ ...world.refreshCookie, domain: 'localhost', httpOnly: true, secure: false, sameSite: 'Strict' }]);
  await page.goto(next);
  await expect(page).not.toHaveURL(/\/login/);
}

async function publicSchedule(world: World) {
  return apiGet<Array<{ id: string; courtId: string | null; scheduledAt: string | null }>>(`/api/v1/public/tournaments/${world.slug}/schedule`, world.token);
}

async function generateDraft(page: Page) {
  await page.getByRole('tab', { name: 'Rencana otomatis' }).click();
  await page.getByRole('button', { name: 'Buat rencana', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Tinjau rencana' })).toBeVisible({ timeout: 30_000 });
}

test('scheduling planner: configure, generate, preview, validate, apply, and the public schedule follows', async ({ page }) => {
  test.setTimeout(180_000);
  const world = await knockoutWorld('planner-apply');
  await signIn(page, world, `/admin/tournaments/${world.tournamentId}`);
  await page.goto(`/admin/tournaments/${world.tournamentId}`);
  await page.getByRole('link', { name: 'Perencana jadwal' }).click();
  await expect(page.getByRole('heading', { name: 'Perencana jadwal' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ringkasan jadwal' })).toContainText('Belum terjadwal3');

  // Configure: rest, buffer and a session tomorrow morning (venue time).
  await page.getByRole('tab', { name: 'Pengaturan' }).click();
  await page.getByLabel('Istirahat minimal pemain (menit)').fill('15');
  await page.getByLabel('Jeda pergantian lapangan (menit)').fill('5');
  await page.getByRole('button', { name: 'Simpan istirahat dan jeda' }).click();
  await expect(page.getByText('Pengaturan jadwal disimpan.').first()).toBeVisible();
  const day = tomorrowInJakarta();
  const sessionForm = page.getByRole('form', { name: 'Tambah sesi' });
  await sessionForm.getByLabel('Nama sesi').fill('Pagi');
  await sessionForm.getByLabel('Mulai').fill(`${day}T08:00`);
  await sessionForm.getByLabel('Selesai').fill(`${day}T12:00`);
  await sessionForm.getByRole('button', { name: 'Tambah sesi' }).click();
  await expect(page.getByText('Sesi ditambahkan.').first()).toBeVisible();

  // Generate and preview: three new bookings, nothing public yet.
  await generateDraft(page);
  const comparison = page.getByRole('table', { name: 'Perbandingan rencana dengan jadwal saat ini' });
  await expect(comparison.getByText('Jadwal baru')).toHaveCount(3);
  await expect(page.getByText(/tidak dijamin optimal/).first()).toBeVisible();
  expect((await publicSchedule(world)).every((match) => match.scheduledAt === null)).toBe(true);

  // Validate (advisory), then apply after the dialog's own fresh check.
  await page.getByRole('button', { name: 'Validasi dengan data terkini' }).click();
  await expect(page.getByText(/Rencana ini bisa diterapkan/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Terapkan rencana…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/3 pertandingan akan dijadwalkan/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Ya, terapkan' }).click();
  await expect(dialog.getByText(/Rencana diterapkan: 3 pertandingan berubah/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Tutup' }).last().click();

  // The published schedule now has every match, inside the session, at venue time.
  const published = await publicSchedule(world);
  expect(published.filter((match) => world.matchIds.includes(match.id)).every((match) => match.courtId !== null && match.scheduledAt !== null)).toBe(true);
  await page.getByRole('tab', { name: 'Papan jadwal' }).click();
  await expect(page.getByRole('region', { name: 'Ringkasan jadwal' })).toContainText('Belum terjadwal0');
  await expect(page.getByRole('region', { name: 'Papan jadwal saat ini' }).getByRole('button', { name: /#\d+ · TP, .*08\.\d\d–/ }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/scheduling-planner-desktop.png', fullPage: true });

  // On a phone: the list view by default, and nothing wider than the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Perencana jadwal' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Daftar' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('table', { name: /Papan jadwal saat ini/ }).getByRole('row')).toHaveCount(4);
  expect(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth + 1')).toBe(true);
  await page.screenshot({ path: 'test-results/scheduling-planner-mobile.png', fullPage: true });
});

test('scheduling planner: a change after generation makes apply stale, and regenerating recovers', async ({ page }) => {
  test.setTimeout(180_000);
  const world = await knockoutWorld('planner-stale');
  const day = tomorrowInJakarta();
  await apiSend('POST', `/api/v1/admin/tournaments/${world.tournamentId}/sessions`, world.token, { label: 'Pagi', startsAt: `${day}T08:00:00+07:00`, endsAt: `${day}T12:00:00+07:00` });
  await signIn(page, world, `/admin/tournaments/${world.tournamentId}/scheduling`);
  await page.goto(`/admin/tournaments/${world.tournamentId}/scheduling`);
  await generateDraft(page);

  // The organiser opens the apply dialog (fresh check passes), then another admin closes a court.
  await page.getByRole('button', { name: 'Terapkan rencana…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Ya, terapkan' })).toBeEnabled();
  const courts = await apiGet<Array<{ id: string }>>(`/api/v1/admin/tournaments/${world.tournamentId}/courts`, world.token);
  await apiSend('POST', `/api/v1/admin/courts/${courts[0]!.id}/unavailability`, world.token, { startsAt: `${day}T08:00:00+07:00`, endsAt: `${day}T09:00:00+07:00`, reason: 'Lantai basah' });
  await dialog.getByRole('button', { name: 'Ya, terapkan' }).click();
  await expect(dialog.getByText(/sudah diubah dari tempat lain/)).toBeVisible();
  expect((await publicSchedule(world)).every((match) => match.scheduledAt === null)).toBe(true);

  // Regenerate from the dialog, then apply the new draft.
  await dialog.getByRole('button', { name: 'Buat ulang rencana' }).click();
  await expect(page.getByRole('heading', { name: 'Tinjau rencana' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Rencana ini bisa diterapkan/).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Terapkan rencana…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Ya, terapkan' }).click();
  await expect(page.getByRole('dialog').getByText(/Rencana diterapkan: 3 pertandingan berubah/)).toBeVisible();
  const published = await publicSchedule(world);
  const closedCourt = courts[0]!.id;
  // Nothing landed on the closed court during its closure (08:00–09:00 venue time = 01:00–02:00Z).
  const closureStart = Date.parse(`${day}T08:00:00+07:00`);
  const closureEnd = Date.parse(`${day}T09:00:00+07:00`);
  for (const match of published.filter((entry) => world.matchIds.includes(entry.id))) {
    expect(match.scheduledAt).not.toBeNull();
    if (match.courtId === closedCourt) expect(Date.parse(match.scheduledAt!) >= closureEnd || Date.parse(match.scheduledAt!) + 30 * 60_000 <= closureStart).toBe(true);
  }
});
