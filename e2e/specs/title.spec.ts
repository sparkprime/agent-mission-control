import { test, expect, settled } from '../fixtures';
import type { Page } from '@playwright/test';
import { seed } from '../support/seed';
import { openSeededSession } from '../pages/flows';
import { SessionPage } from '../pages/session';

/**
 * The document title: the leaf of what the screen shows — session title,
 * project folder, connection name, in that order — comes first and the brand
 * last, so a truncated tab strip still identifies the tab. The hidden-tab
 * attention prefixes on top of the live title are covered in attention.spec.
 */

function title(page: Page): Promise<string> {
  return page.evaluate(() => document.title);
}

test.describe('the document title', () => {
  test('leads with the session title and follows renames', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await expect.poll(() => title(page)).toBe('Mission Control');
    await openSeededSession(page, agent);
    await expect.poll(() => title(page)).toBe('Fix auth bug — Mission Control');

    // A rename is `session/set_title` followed by `session_info_update`; the
    // title follows what the agent answers, not what was typed.
    const session = new SessionPage(page);
    await session.renameButton.click();
    await session.titleInput.fill('Investigate OAuth timeout');
    await session.titleInput.press('Enter');
    await expect.poll(() => title(page)).toBe('Investigate OAuth timeout — Mission Control');
    await settled(page, agent);
  });

  test('connection and project bookmarks land on Home', async ({ page, agent, allow }) => {
    await seed(page, agent);
    for (const path of ['/c/c-e2e-1', '/c/c-e2e-1/d/' + encodeURIComponent('/home/user/notes')]) {
      allow.socketClose();
      await page.goto(path);
      await expect(page).toHaveURL('/');
      await expect(page.locator('app-landing-page')).toBeVisible();
      await expect.poll(() => title(page)).toBe('Mission Control');
    }

    // The static screens name the page; the rail has no link to Connections.
    allow.socketClose();
    await page.goto('/connections');
    // The old Connections URL redirects to Settings.
    await page.waitForURL('**/settings');
    await expect.poll(() => title(page)).toBe('Settings — Mission Control');
    await settled(page, agent);
  });
});
