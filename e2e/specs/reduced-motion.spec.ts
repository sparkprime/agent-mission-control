import { test, expect, settled } from '../fixtures';
import type { Locator } from '@playwright/test';
import { seed } from '../support/seed';
import { ConnectionsPage } from '../pages/connections';

/**
 * The global reduced-motion override (src/styles.scss), pinned by computed
 * style. It shortens every animation rather than removing it, so animation
 * events still fire — but on its own that is an anti-pattern for an infinite
 * loop, which at the squashed duration cycles a thousand times a second. The
 * display samples that as a strobe: the busy spinner flashes at the frame
 * rate (seen on a system with the preference on) instead of calming down. So
 * the override also cuts the iteration count to one: under reduce the spinner
 * runs a single near-instant cycle and stops.
 *
 * The pinned spinner is the settings Test's pending row, held open by a
 * delayed handshake, so both sides of the flip read on the same live element.
 */

/** The computed animation contract of one element: how long, how many times. */
function animation(locator: Locator): Promise<{ duration: string; iterations: string }> {
  return locator.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { duration: cs.animationDuration, iterations: cs.animationIterationCount };
  });
}

test.describe('reduced motion', () => {
  test('reduce cuts the busy spinner to one cycle, not a faster spin', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    // The test connection is the profile's second socket; slow its handshake
    // so the pending row is observable across both reads.
    agent.faults.delay('initialize', 3000, { socket: 'second' });
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
    const card = connections.card('fake-v2');
    await expect(card.statusBadge).toHaveText(/ready/);
    await card.testButton.click();
    await expect(card.testingRow).toBeVisible();
    const spinner = card.testingRow.locator('.spinner');
    await expect(spinner).toBeVisible();

    // Without the preference: the declared loop.
    expect(await animation(spinner)).toEqual({ duration: '0.8s', iterations: 'infinite' });

    // With it: one near-instant cycle, then frozen — not the same loop
    // accelerated a thousandfold.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await animation(spinner)).toEqual({ duration: '0.001s', iterations: '1' });

    // The probe completes either way; the pending row becomes the matrix.
    await expect(card.protocolBadge).toHaveText(/protocol v\d/);
    await settled(page, agent);
    allow.socketClose();
  });
});
