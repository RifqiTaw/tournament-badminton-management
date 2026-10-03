import { expect, type Locator, type Page } from '@playwright/test';

import type { TestUser } from './fixtures.js';

/**
 * Fills and submits the real registration form. Only ever reached anonymously — this
 * is public self-service signup (MC-11: there is no admin-creates-a-user endpoint any
 * more), not an account an operator provisions.
 */
export async function register(page: Page, user: TestUser): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Full name').fill(user.fullName);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/register'));
}

/** ConfirmAction: a trigger button opens a dialog whose own button is literally "Confirm". */
export async function confirmDialog(page: Page, trigger: Locator): Promise<void> {
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(dialog).toBeHidden();
}

/**
 * Creates a master player from /admin/players. The dialog first checks the directory for
 * similar names; these fixtures are distinct people, so "Create new anyway" is taken if
 * offered. A successful create opens the player's detail, which is closed again.
 */
export async function createMasterPlayer(page: Page, fullName: string): Promise<void> {
  await page.getByRole('button', { name: 'New player', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill(fullName);
  await dialog.getByRole('button', { name: 'Create player', exact: true }).click();
  const heading = page.getByRole('heading', { name: fullName, exact: true });
  const anyway = dialog.getByRole('button', { name: 'Create new anyway', exact: true });
  await expect(heading.or(anyway)).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await expect(heading).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
}

/** Picks a player for a registration slot from the master-directory list (filtered by name). */
export async function selectDirectoryPlayer(page: Page, slot: 'Player one' | 'Player two', fullName: string): Promise<void> {
  await page.getByLabel(`Search ${slot.toLowerCase()}`).fill(fullName);
  await page.getByRole('listbox', { name: `${slot} options` }).getByRole('button', { name: new RegExp(fullName) }).click();
  await expect(page.getByLabel(`${slot} selected`)).toContainText(fullName);
}

/** Group stage: lay a random draw on the board, then activate exactly that board. */
export async function activateGroupStageWithRandomDraw(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Random draw', exact: true }).click();
  await expect(page.getByText(/Not in a group \(0\)/)).toBeVisible();
  await confirmDialog(page, page.getByRole('button', { name: 'Activate group stage', exact: true }));
}

/** TeamOutcome (walkover/retirement): dialog defaults to the home team; its button says "Confirm outcome". */
export async function confirmOutcomeDialog(page: Page, triggerName: string): Promise<void> {
  await page.getByRole('button', { name: triggerName, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirm outcome', exact: true }).click();
  await expect(dialog).toBeHidden();
}

export async function scorePointsToWin(page: Page): Promise<void> {
  const homePoint = page.getByRole('button', { name: /^Point for /, exact: false }).first();
  for (let i = 0; i < 3; i += 1) await homePoint.click();
  await confirmDialog(page, page.getByRole('button', { name: 'Complete set', exact: true }));
  // The scorer view's own ConfirmAction closes its dialog before awaiting the mutation
  // (unlike the admin one), so right after "Complete set" the match may still be
  // mid-transition. Completing the deciding set of a bestOf:1 match auto-completes the
  // match itself, so poll for either outcome to settle before deciding what to do.
  const finalResult = page.getByRole('heading', { name: 'Final result' });
  const completeMatchButton = page.getByRole('button', { name: 'Complete match', exact: true });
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
 * ("Create community"), so the submit click has to stay scoped to the open dialog —
 * clicking the page-level trigger label again would just reopen it.
 */
export async function createCommunity(page: Page, name: string, slug: string): Promise<void> {
  await page.goto('/communities');
  await page.getByRole('button', { name: 'Create community', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Slug').fill(slug);
  await dialog.getByRole('button', { name: 'Create community', exact: true }).click();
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
  if (role === 'ADMIN') await page.getByLabel('Role').selectOption('ADMIN');
  await page.getByRole('button', { name: 'Send invite', exact: true }).click();
  await expect(page.getByText(`Invitation created for ${email}`, { exact: false })).toBeVisible();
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
  await page.getByRole('link', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Full name').fill(user.fullName);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.waitForURL(/\/invitations\//);
  await page.getByRole('button', { name: 'Accept invitation', exact: true }).click();
  await page.waitForURL(/\/communities(\/|$|\?)/);
}
