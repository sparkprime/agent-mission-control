import { test } from '../fixtures';
import { seed } from '../support/seed';
import { openSeededSession } from '../pages/flows';
import { Transcript } from '../pages/session';

/**
 * One 1440x900 shot of the demo session per colour scheme, with the diff open.
 * The fixed waits are deliberate: a picture has no state to wait on, so they
 * let layout and the scroll pin settle before the capture.
 */
for (const theme of ['light', 'dark'] as const) {
  test(`session screenshot (${theme})`, async ({ page, agent }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await seed(page, agent, {
      connections: [{ profile: 'v2', name: 'workstation', expanded: true }],
      prefs: { theme },
    });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v2', connectionName: 'workstation' });

    const transcript = new Transcript(page);
    await transcript.toolCallRow('Edit src/auth/login.ts').click();
    await page.waitForTimeout(1000);
    // Show the conversation from its first prompt, not pinned to the latest
    // output: scroll once the layout has settled, and let the scroll event
    // release the sticky-bottom pin.
    await transcript.scroll.evaluate((el) => (el.scrollTop = 0));
    await page.waitForTimeout(500);

    await page.screenshot({ path: `docs/screenshots/session-${theme}.png` });
  });
}
