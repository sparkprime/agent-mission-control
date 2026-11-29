import { test, expect, settled } from '../fixtures';
import type { Page } from '@playwright/test';
import { seed } from '../support/seed';
import { SessionPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/**
 * Hidden-tab attention: a tab in the background flags a title prefix, a
 * favicon badge and (with the preference on and permission granted) an OS
 * notification when the open session needs input or finishes a turn, and
 * clears both signs when it becomes visible again.
 *
 * Named exceptions to "no mocks below the DOM", alongside the storage-quota
 * spec in `settings.spec.ts`: headless Chromium cannot hide a tab
 * (`bringToFront` leaves `document.visibilityState` at `visible`), so
 * `patchTabVisibility` overrides `Document.prototype.visibilityState` and
 * dispatches real `visibilitychange` events; and OS notifications cannot be
 * observed from outside the page, so `patchNotifications` replaces
 * `window.Notification` with a recorder whose `permission` reads `granted`.
 * Both patches are browser APIs from the outside; the app runs unchanged.
 */

/** Override the page's visibility state; `setTabVisible` flips it. */
async function patchTabVisibility(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    let state = document.visibilityState;
    Object.defineProperty(Document.prototype, 'visibilityState', {
      configurable: true,
      get: () => state,
    });
    (window as unknown as { __amcSetTabVisible: (visible: boolean) => void }).__amcSetTabVisible = (
      visible: boolean,
    ) => {
      state = visible ? 'visible' : 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    };
    void original;
  });
}

/** Take the patched tab to the background or back. */
function setTabVisible(page: Page, visible: boolean): Promise<void> {
  return page.evaluate((v) => {
    (window as unknown as { __amcSetTabVisible: (visible: boolean) => void }).__amcSetTabVisible(v);
  }, visible);
}

/**
 * Replace `window.Notification` with a recorder. `permission` reads as
 * granted, so the app's notification branch is genuinely reached.
 */
async function patchNotifications(page: Page): Promise<void> {
  await page.evaluate(() => {
    (
      window as unknown as {
        __amcNotifications: { title: string; body?: string }[];
      }
    ).__amcNotifications = [];
    window.Notification = class {
      static get permission(): NotificationPermission {
        return 'granted';
      }
      static requestPermission(): Promise<NotificationPermission> {
        return Promise.resolve('granted');
      }
      constructor(
        public title: string,
        public options: NotificationOptions | undefined,
      ) {
        (
          window as unknown as {
            __amcNotifications: { title: string; body?: string }[];
          }
        ).__amcNotifications.push({ title, body: options?.body });
      }
    } as unknown as typeof Notification;
  });
}

/** The notifications the recorder has seen so far. */
function recordedNotifications(page: Page): Promise<{ title: string; body?: string }[]> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __amcNotifications: { title: string; body?: string }[];
        }
      ).__amcNotifications ?? [],
  );
}

test.describe('hidden-tab attention', () => {
  test('a session needing input in a hidden tab flags the title, favicon and notifies', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { prefs: { notifications: true } });
    await page.goto('/');
    await openSeededSession(page, agent);
    await patchTabVisibility(page);
    await patchNotifications(page);
    const session = new SessionPage(page);
    const title = () => page.evaluate(() => document.title);
    const favicon = () =>
      page.evaluate(() => document.querySelector<HTMLLinkElement>("link[rel~='icon']")?.href ?? '');

    // The tab goes to the background, and a turn starts in it.
    await setTabVisible(page, false);
    await session.composer.send_('a hidden turn');

    // The agent asks for permission: the tab is hidden, so the signs go up.
    // The title leads with the live session title, the attention flag before it.
    await expect.poll(title).toBe('⚠ Input needed · Fix auth bug — Mission Control');
    await expect.poll(favicon).toMatch(/^data:image\/png;base64,/);
    expect(await recordedNotifications(page)).toEqual([
      {
        title: 'This session needs your input',
        body: expect.stringContaining('/home/user/agent-mission-control'),
      },
    ]);

    // Coming back to the tab clears the signs.
    await setTabVisible(page, true);
    await expect.poll(title).toBe('Fix auth bug — Mission Control');
    expect(await favicon()).not.toMatch(/^data:image\/png;base64,/);

    // The app keeps working: the turn finishes once answered.
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
  });

  test('a finished turn in a hidden tab flags done, and the preference gates the notification', async ({
    page,
    agent,
  }) => {
    // The notifications preference is off (the seed default): the title and
    // favicon still flag, the OS notification does not.
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    await patchTabVisibility(page);
    await patchNotifications(page);
    const session = new SessionPage(page);
    const title = () => page.evaluate(() => document.title);

    await setTabVisible(page, false);
    await session.composer.send_('a finishing turn');
    // Answer from the background and let the turn end there.
    await session.permission.option('Allow once').click();
    // The turn retitles the session, and the "done" flag lands on the new title.
    await expect.poll(title).toBe('✓ Done · a finishing turn — Mission Control');
    await expect(session.composer.send).toBeVisible();
    expect(await recordedNotifications(page)).toEqual([]);

    await setTabVisible(page, true);
    await expect.poll(title).toBe('a finishing turn — Mission Control');
    await settled(page, agent);
  });
});
