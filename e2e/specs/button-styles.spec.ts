import { test, expect, settled } from '../fixtures';
import type { Locator, Page } from '@playwright/test';
import { seed } from '../support/seed';
import { ConnectionsPage } from '../pages/connections';
import { SessionPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/**
 * Button state styles: the shared button primitives in
 * src/styles.scss keep their token contract under the pointer, in both
 * themes. Behavioural specs prove a click works; nothing else in the suite
 * looks at what a state *paints*, and a state style can be clobbered by the
 * cascade with no oracle noticing — `.btn:hover:not(:disabled)` (0,3,0)
 * out-specified `.btn.primary` (0,2,0), repainting the accent background to
 * `--bg-hover` and leaving the accent label on it. So the hover contract is
 * pinned here, by computed style, against the live tokens: assertions track
 * what the theme resolves to, not hardcoded colors.
 */

interface Paint {
  background: string;
  color: string;
  hovered: boolean;
}

/** Computed paint of one element, plus proof the pointer is really over it. */
async function paint(locator: Locator): Promise<Paint> {
  return locator.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { background: cs.backgroundColor, color: cs.color, hovered: el.matches(':hover') };
  });
}

/**
 * What a theme token resolves to on this page, read through a probe element
 * — so the assertions follow the theme, not hardcoded colors.
 */
async function token(page: Page, name: string): Promise<string> {
  return page.evaluate((n) => {
    const probe = document.createElement('div');
    probe.style.backgroundColor = `var(${n})`;
    document.body.appendChild(probe);
    const resolved = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return resolved;
  }, name);
}

/**
 * Freeze cosmetic transitions on the page (the CSP allows injected styles).
 * The buttons transition `background` over 0.12s, and a read racing that
 * interpolation is a coin flip between the pre- and post-hover values —
 * which for a primary button are the same value, so a racing read could
 * pass on the pre-hover paint. With transitions off, the computed style is
 * the declared hover value the moment the pointer lands: one read, exact.
 */
async function pinTransitions(page: Page): Promise<void> {
  await page.addStyleTag({ content: '* { transition: none !important; }' });
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`button state styles (${theme})`, () => {
    test('a primary button keeps its accent and its readable label on hover', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { prefs: { theme } });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/connections');
      await pinTransitions(page);
      // The button from the field report: `Add connection` (`btn primary`).
      const add = new ConnectionsPage(page).addButton;

      // At rest the primary is the accent surface with its own label color.
      const accent = await token(page, '--accent');
      const label = await token(page, '--accent-text');
      expect(label, 'the label color must differ from its surface').not.toBe(accent);
      const rest = await paint(add);
      expect(rest.hovered).toBe(false);
      expect(rest.background).toBe(accent);
      expect(rest.color).toBe(label);

      // Hover must not repaint the accent surface: the generic
      // `.btn:hover:not(:disabled)` background out-specifies the variant
      // (it is (0,3,0) to `.btn.primary`'s (0,2,0)), so the variant restates
      // it — see `.btn.primary:hover:not(:disabled)` in styles.scss.
      await add.hover();
      const hover = await paint(add);
      expect(hover.hovered, 'the pointer must be over the button for this to mean anything').toBe(
        true,
      );
      expect(hover.background).toBe(accent);
      expect(hover.color).toBe(label);

      await settled(page, agent);
    });

    test('plain and icon buttons take the hover surface', async ({ page, agent }) => {
      await seed(page, agent, { prefs: { theme } });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/connections');
      await pinTransitions(page);
      const card = new ConnectionsPage(page).card('fake-v2');

      // `.btn` (rendered `.btn.small`): hover swaps in the hover surface and
      // leaves the label alone.
      const testButton = card.testButton;
      await testButton.hover();
      const plain = await paint(testButton);
      expect(plain.hovered).toBe(true);
      expect(plain.background).toBe(await token(page, '--bg-hover'));
      expect(plain.color).toBe(await token(page, '--text'));

      // `.icon-btn`: hover takes the surface and brightens the glyph.
      const menuButton = card.menuButton;
      await menuButton.hover();
      const icon = await paint(menuButton);
      expect(icon.hovered).toBe(true);
      expect(icon.background).toBe(await token(page, '--bg-hover'));
      expect(icon.color).toBe(await token(page, '--text'));

      await settled(page, agent);
    });

    test('the permission card options stay readable on hover', async ({ page, agent }) => {
      await seed(page, agent, { prefs: { theme } });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');
      await pinTransitions(page);
      await openSeededSession(page, agent);
      const session = new SessionPage(page);
      // The fake asks permission on every normal turn.
      await session.composer.send_('run the suite');
      await expect(session.permission.root).toContainText('Run `npm test`?');

      // `Reject` is the `reject_once` option → `.btn.danger`: hover swaps in
      // the danger surface and keeps the danger label readable on it.
      const reject = session.permission.option('Reject');
      await reject.hover();
      const danger = await paint(reject);
      expect(danger.hovered).toBe(true);
      expect(danger.background).toBe(await token(page, '--danger-soft'));
      expect(danger.color).toBe(await token(page, '--danger'));
      expect(danger.color, 'the label color must differ from its surface').not.toBe(
        danger.background,
      );

      // `Allow once` is the `allow_once` option → `.btn.primary` again, in
      // the session context.
      const allow = session.permission.option('Allow once');
      await allow.hover();
      const primary = await paint(allow);
      expect(primary.hovered).toBe(true);
      expect(primary.background).toBe(await token(page, '--accent'));
      expect(primary.color).toBe(await token(page, '--accent-text'));

      // The card's own dismiss button is an `.icon-btn`.
      const dismiss = session.permission.dismiss;
      await dismiss.hover();
      const icon = await paint(dismiss);
      expect(icon.hovered).toBe(true);
      expect(icon.background).toBe(await token(page, '--bg-hover'));

      // Answer the card so the turn and the socket end cleanly.
      await session.permission.option('Allow once').click();
      await expect(session.permission.all).toHaveCount(0);
      await settled(page, agent);
    });
  });
}
