import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { SessionPage, SettingsPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import { LandingPage } from '../pages/landing';

/**
 * Keyboard: Enter / Ctrl+Enter modes, Esc closing the popover before
 * stopping a turn, and Tab left alone. Each test seeds its own connection
 * with the preferences it needs (the seed applies once per context).
 */
test.describe('keyboard', () => {
  test('Enter sends; Shift+Enter inserts a newline (default preference)', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const composer = session.composer;
    const mark = agent.log.mark();
    await composer.type('enter sends');
    await composer.textarea.press('Shift+Enter');
    await composer.textarea.type('second line');
    await expect(composer.textarea).toHaveValue(/enter sends\nsecond line/);
    await composer.textarea.press('Enter');
    await session.permission.option('Allow once').click();
    await expect(composer.send).toBeVisible();
    await settled(page, agent);
    // Exactly one prompt; the Shift+Enter was a newline.
    expect(agent.log.count('session/prompt', mark)).toBe(1);
  });

  test('Ctrl+Enter sends when Enter is set to newline', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/settings');
    const enterToSend = new SettingsPage(page).enterToSendCheckbox;
    await expect(enterToSend).toBeChecked();
    await enterToSend.uncheck();
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const composer = session.composer;
    const mark = agent.log.mark();
    await composer.type('ctrl enter sends');
    await composer.textarea.press('Enter');
    await expect(composer.textarea).toHaveValue(/ctrl enter sends\n/);
    await composer.textarea.press('Control+Enter');
    await session.permission.option('Allow once').click();
    await expect(composer.send).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/prompt', mark)).toBe(1);
  });

  test('Esc closes the popover first, and stops the turn only when nothing is open', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const composer = session.composer;
    // Start a turn, then open the slash popover while it runs.
    await composer.send_('a running turn');
    await expect(composer.stop).toBeVisible();
    await composer.type('/');
    await expect(composer.slashPopover).toBeVisible();
    await composer.textarea.press('Escape');
    // The popover consumed the Escape; the turn is still running.
    await expect(composer.slashPopover).toBeHidden();
    await expect(composer.stop).toBeVisible();
    expect(agent.log.count('session/cancel')).toBe(0);
    // Nothing else would consume it now: Esc stops the turn.
    await composer.textarea.press('Escape');
    await session.permission.option('Allow once').click();
    await expect(composer.send).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/cancel')).toBe(1);
  });

  test('Tab is never overridden', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const composer = session.composer;
    await composer.textarea.focus();
    const focused = () => page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA');
    await expect.poll(focused).toBe(true);
    await composer.textarea.press('Tab');
    // Default browser behavior: focus left the textarea.
    await expect.poll(focused).toBe(false);
    await settled(page, agent);
    void session;
  });
});

test.describe('touch-first keyboard', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('Enter inserts a newline and the Send button submits', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await new LandingPage(page).recent.filter({ hasText: 'Fix auth bug' }).first().tap();
    const session = new SessionPage(page);
    const composer = session.composer;
    const mark = agent.log.mark();
    await composer.type('first line');
    await composer.textarea.press('Enter');
    await expect(composer.textarea).toHaveValue('first line\n');
    expect(agent.log.count('session/prompt', mark)).toBe(0);
    await composer.send.tap();
    await session.permission.option('Allow once').tap();
    await expect(composer.send).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/prompt', mark)).toBe(1);
  });

  test('Settings hides the Enter-to-send preference', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/settings');
    const settings = new SettingsPage(page);
    await expect(settings.heading).toBeVisible();
    await expect(settings.enterToSendCheckbox).toBeHidden();
    await settled(page, agent);
  });
});
