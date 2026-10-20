import { expect, type Locator, type Page } from '@playwright/test';

import type { TestUser } from './fixtures.js';

/**
 * Selectors follow the Indonesian UI exactly as users read it. When a production label
 * changes, change it here — never the other way round.
 */

/**
 * Fills and submits the real registration form. Only ever reached anonymously — this
 * is public self-service signup (MC-11: there is no admin-creates-a-user endpoint any
 * more), not an account an operator provisions.
 */
export async function register(page: Page, user: TestUser): Promise<void> {
  await page.goto('/register');
  await fillRegistration(page, user);
  await page.waitForURL((url) => !url.pathname.startsWith('/register'));
}

async function fillRegistration(page: Page, user: TestUser): Promise<void> {
  await page.getByLabel('Nama lengkap').fill(user.fullName);
  await page.getByLabel('Email').fill(user.email);
  // "Kata sandi" is also part of the show/hide button's name, so the field is matched exactly.
  await page.getByLabel('Kata sandi', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Buat akun', exact: true }).click();
}

/** ConfirmAction: a trigger button opens a dialog whose own confirm button is "Ya, lanjutkan". */
export async function confirmDialog(page: Page, trigger: Locator): Promise<void> {
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Ya, lanjutkan', exact: true }).click();
  await expect(dialog).toBeHidden();
}

/**
 * Creates a master player from /admin/players. The dialog first checks the directory for
 * similar names; these fixtures are distinct people, so "Tetap buat baru" is taken if
 * offered. A successful create opens the player's detail, which is closed again.
 */
export async function createMasterPlayer(page: Page, fullName: string): Promise<void> {
  await page.getByRole('button', { name: 'Pemain baru', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nama lengkap').fill(fullName);
  await dialog.getByRole('button', { name: 'Buat pemain', exact: true }).click();
  const heading = page.getByRole('heading', { name: fullName, exact: true });
  const anyway = dialog.getByRole('button', { name: 'Tetap buat baru', exact: true });
  await expect(heading.or(anyway)).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await expect(heading).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
}

/** Picks a player for a registration slot: open the picker, search the directory, choose by name. */
export async function selectDirectoryPlayer(page: Page, slot: 'Pemain 1' | 'Pemain 2', fullName: string): Promise<void> {
  const lower = slot.toLowerCase();
  await page.getByRole('button', { name: `Pilih ${lower}…` }).click();
  await page.getByLabel(`Cari ${lower}`).fill(fullName);
  await page.getByRole('listbox', { name: `Pilihan ${lower}` }).getByRole('button', { name: new RegExp(fullName) }).click();
  await expect(page.getByLabel(`${slot} dipilih`)).toContainText(fullName);
}

/** Group stage: lay a random draw on the board, then activate exactly that board. */
export async function activateGroupStageWithRandomDraw(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Undian acak', exact: true }).click();
  await expect(page.getByText(/Belum masuk grup \(0\)/)).toBeVisible();
  await confirmDialog(page, page.getByRole('button', { name: 'Aktifkan fase grup', exact: true }));
}

/** TeamOutcome (walkover/retirement): the dialog defaults to the home team; its confirm button is "Konfirmasi hasil". */
export async function confirmOutcomeDialog(page: Page, triggerName: string): Promise<void> {
  await page.getByRole('button', { name: triggerName, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Konfirmasi hasil', exact: true }).click();
  await expect(dialog).toBeHidden();
}

export async function scorePointsToWin(page: Page): Promise<void> {
  const homePoint = page.getByRole('button', { name: /^Poin untuk /, exact: false }).first();
  for (let i = 0; i < 3; i += 1) await homePoint.click();
  await confirmDialog(page, page.getByRole('button', { name: 'Selesaikan gim', exact: true }));
  // The scorer view's own ConfirmAction closes its dialog before awaiting the mutation
  // (unlike the admin one), so right after "Selesaikan gim" the match may still be
  // mid-transition. Completing the deciding set of a bestOf:1 match auto-completes the
  // match itself, so poll for either outcome to settle before deciding what to do.
  const finalResult = page.getByRole('heading', { name: 'Hasil akhir' });
  const completeMatchButton = page.getByRole('button', { name: 'Selesaikan pertandingan', exact: true });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await finalResult.isVisible().catch(() => false)) break;
    if (await completeMatchButton.isEnabled().catch(() => false)) break;
    await page.waitForTimeout(100);
  }
  if (!(await finalResult.isVisible().catch(() => false))) {
    await confirmDialog(page, completeMatchButton);
  }
  await expect(finalResult).toBeVisible({ timeout: 10_000 });
}

/**
 * From wherever `/communities` already is (where a fresh registration itself lands),
 * drives the create-community dialog. Its trigger and submit button share one label
 * ("Buat komunitas"), so the submit click has to stay scoped to the open dialog —
 * clicking the page-level trigger label again would just reopen it.
 */
export async function createCommunity(page: Page, name: string, slug: string): Promise<void> {
  await page.goto('/communities');
  await page.getByRole('button', { name: 'Buat komunitas', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nama').fill(name);
  await dialog.getByLabel('Alamat (slug)').fill(slug);
  await dialog.getByRole('button', { name: 'Buat komunitas', exact: true }).click();
  await page.waitForURL(/\/admin(\/|$|\?)/);
}

/**
 * Invites `email` from the community members page (the caller must already be there)
 * and returns the one-time acceptance link the UI shows only once — there is no
 * outbound email in this app (see community-members-view.tsx), so the link itself is
 * the only handoff, exactly as a real admin would copy and paste it.
 */
export async function inviteMember(page: Page, email: string, role: 'ADMIN' | 'MEMBER'): Promise<string> {
  await page.getByLabel('Email').fill(email);
  if (role === 'ADMIN') await page.getByLabel('Peran', { exact: true }).selectOption({ label: 'Admin' });
  await page.getByRole('button', { name: 'Buat undangan', exact: true }).click();
  await expect(page.getByText(`Undangan untuk ${email} sudah dibuat`, { exact: false })).toBeVisible();
  return page.locator('input[readonly]').inputValue();
}

/**
 * The "new user accepts an invite" path (MC-11 #2): an anonymous page opens the link
 * and registers a fresh account rather than signing in to an existing one, then
 * accepts — landing on /communities already a member at the invited role. The caller
 * is responsible for any assertions on the preview screen beforehand; this only drives
 * the mechanics once that proof has already been made once (see community-lifecycle's
 * "User B" scenario).
 */
export async function registerAndAcceptInvite(page: Page, link: string, user: TestUser): Promise<void> {
  await page.goto(link);
  await page.getByRole('link', { name: 'Buat akun', exact: true }).click();
  await fillRegistration(page, user);
  await page.waitForURL(/\/invitations\//);
  await page.getByRole('button', { name: 'Terima undangan', exact: true }).click();
  await page.waitForURL(/\/communities(\/|$|\?)/);
}
