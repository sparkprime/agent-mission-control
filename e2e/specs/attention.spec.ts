import { test, expect, settled } from '../fixtures';
import type { Page } from '@playwright/test';
import { seed } from '../support/seed';
import { SessionPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/**
 * Hidden-tab attention: a tab in the background flags a title prefix and
 * (with the preference on and permission granted) an OS notification when
 * the open session needs input or finishes a turn, and clears the prefix
 * when the tab becomes visible again. The favicon is the other tab-strip
 * sign but not this one's: a live status badge painted whether the tab is
 * visible or not, specced unpatched below.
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
  test('a session needing input in a hidden tab flags the title and notifies', async ({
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

    // The agent asks for permission: the tab is hidden, so the flag goes up.
    // The title leads with the live session title, the attention flag before
    // it; the icon stays the standard one, because a pending request is
    // "needs you", the unmarked status.
    await expect.poll(title).toBe('⚠ Input needed · Fix auth bug — Mission Control');
    await expect.poll(favicon).toMatch(/\/favicon\.svg$/);
    expect(await recordedNotifications(page)).toEqual([
      {
        title: 'This session needs your input',
        body: expect.stringContaining('/home/user/agent-mission-control'),
      },
    ]);

    // Coming back to the tab clears the prefix.
    await setTabVisible(page, true);
    await expect.poll(title).toBe('Fix auth bug — Mission Control');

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

test.describe('favicon status', () => {
  test('the icon tracks the open session live: busy green, stopped-unclean red', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    const favicon = () =>
      page.evaluate(() => document.querySelector<HTMLLinkElement>("link[rel~='icon']")?.href ?? '');

    // A running turn paints the busy satellite. A live status, not a
    // hidden-tab flag: no visibility patch, no backgrounding.
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'running' });
    await expect.poll(favicon).toMatch(/\/favicon-busy\.svg$/);

    // A turn that stops uncleanly paints red, whatever the reason...
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'refusal' });
    await expect.poll(favicon).toMatch(/\/favicon-error\.svg$/);

    // ...and red stays for as long as the session sits there stopped.
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'error' });
    await expect.poll(favicon).toMatch(/\/favicon-error\.svg$/);

    // A clean end turn is the standard icon again, and the next turn clears
    // red by itself: the running report resets the stop reason.
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
    await expect.poll(favicon).toMatch(/\/favicon\.svg$/);
    agent.push(sessionId, {
      sessionUpdate: 'state_update',
      state: 'idle',
      stopReason: 'cancelled',
    });
    await expect.poll(favicon).toMatch(/\/favicon-error\.svg$/);
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'running' });
    await expect.poll(favicon).toMatch(/\/favicon-busy\.svg$/);
    await settled(page, agent);
  });
});
