import { test, expect, settled } from '../fixtures';
import type { Locator, Page } from '@playwright/test';
import { seed } from '../support/seed';
import { openSeededSession } from '../pages/flows';
import { Rail } from '../pages/rail';
import { SessionPage, Transcript } from '../pages/session';

/**
 * The shell around the routed screens: the rail's visibility toggle, the
 * resize handle (keyboard and pointer) with its size bounds, and the narrow
 * viewport where the rail becomes a full-screen panel. Visibility and
 * width are this tab's (`core/persistence/tab-store.ts`): a reload keeps
 * them.
 */
test.describe('the shell', () => {
  test.beforeEach(async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
  });

  const railPane = (page: Page): Locator => page.locator('aside.rail-pane');
  const railWidth = (page: Page): Promise<string> =>
    railPane(page).evaluate((el) => getComputedStyle(el).width);

  test('the rail hides and shows, and a reload keeps the hidden state', async ({
    page,
    agent,
    allow,
  }) => {
    const hide = page.getByRole('button', { name: 'Hide sessions' });
    await expect(hide).toBeVisible();
    await hide.click();
    await expect(railPane(page)).toHaveCount(0);
    // The way back is the toggle left behind in the main pane.
    const show = page.getByRole('button', { name: 'Show sessions' });
    await expect(show).toBeVisible();
    // Hidden is this tab's own memory: a reload keeps it.
    allow.socketClose();
    await page.reload();
    await expect(railPane(page)).toHaveCount(0);
    await show.click();
    await expect(railPane(page)).toBeVisible();
    await expect(hide).toBeVisible();
    await settled(page, agent);
  });

  test('arrow keys resize the rail within its bounds', async ({ page, agent }) => {
    const handle = page.locator('.resize-handle');
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    expect(await railWidth(page)).toBe('384px');
    await page.keyboard.press('ArrowLeft');
    expect(await railWidth(page)).toBe('360px');
    // The bounds clamp: seven presses take it past the minimum of 200.
    for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowLeft');
    expect(await railWidth(page)).toBe('200px');
    // …and back within the bounds from the right side.
    await page.keyboard.press('ArrowRight');
    expect(await railWidth(page)).toBe('224px');
    await settled(page, agent);
  });

  test('the pointer drags the rail wider', async ({ page, agent }) => {
    const box = await railPane(page).boundingBox();
    if (!box) throw new Error('the rail pane has no box');
    // The handle sits across the pane's right edge.
    const x = box.x + box.width;
    const y = box.y + Math.floor(box.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 120, y, { steps: 4 });
    await page.mouse.up();
    expect(await railWidth(page)).toBe('480px');
    await settled(page, agent);
  });

  test('the wide toggle anchors to the pane corner, shown or hidden', async ({ page, agent }) => {
    const boxOf = async (name: string) => {
      const box = await page.getByRole('button', { name }).boundingBox();
      if (!box) throw new Error('no box for ' + name);
      return { x: box.x, y: box.y };
    };
    // Shown, the toggle sits at the boundary, the rail's right edge.
    const shown = await boxOf('Hide sessions');
    expect(shown.y).toBe(8);
    await page.getByRole('button', { name: 'Hide sessions' }).click();
    // Hidden, the same button keeps the corner at the same height; Settings
    // joins it while the rail is gone.
    const hidden = await boxOf('Show sessions');
    expect(hidden).toEqual({ x: 10, y: shown.y });
    await expect(page.getByRole('link', { name: 'Settings', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show sessions' }).click();
    expect(await boxOf('Hide sessions')).toEqual(shown);
    // Shown again, Settings lives in the rail's footer instead.
    await expect(page.locator('.rail-foot').getByRole('link', { name: 'Settings' })).toBeVisible();
    await settled(page, agent);
  });

  test('a narrow viewport makes the rail fill the screen', async ({ page, agent }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    const show = page.getByRole('button', { name: 'Show sessions' });
    await expect(railPane(page)).toBeHidden();
    await show.click();
    await expect(railPane(page)).toHaveCSS('width', '800px');
    await expect(railPane(page)).toHaveCSS('height', '600px');
    await expect(page.locator('.resize-handle')).toBeHidden();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(railPane(page)).toBeHidden();
    await expect(show).toBeFocused();
    // Closing the panel does not change the wide sidebar's visibility.
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(railPane(page)).toBeVisible();
    await expect(page.locator('.resize-handle')).toBeVisible();
    await expect(railPane(page)).toHaveCSS('width', '360px');
    await settled(page, agent);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 320, height: 680 }, isMobile: true, hasTouch: true });

  test('the top bar shows the brand on home and an arrow back to it elsewhere', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Mission Control' });
    const show = nav.getByRole('button', { name: 'Show sessions' });
    const brand = nav.getByRole('link', { name: 'Mission Control' });
    await expect(brand).toBeVisible();
    // The bar keeps its arrangement: the brand on the left, the buttons
    // pushed to the right edge, not packed left behind it.
    const brandBox = (await brand.boundingBox())!;
    const cogBox = (await nav.getByRole('link', { name: 'Settings' }).boundingBox())!;
    expect(brandBox.x).toBeLessThan(cogBox.x);
    expect(cogBox.x + cogBox.width).toBeGreaterThan(300);
    // A session replaces the brand with the way home. The drawer opens the
    // rail each time: on a phone the rail is behind it.
    await show.tap();
    const other = await openSeededSession(page, agent, {
      title: 'Refactor transcript rendering',
    });
    await show.tap();
    await openSeededSession(page, agent);
    await expect(nav.getByRole('link', { name: 'Mission Control' })).toHaveCount(0);
    const home = nav.getByRole('link', { name: 'Home' });
    await expect(home).toBeVisible();
    // A session waiting on this browser marks the Sessions button.
    const toggle = nav.getByRole('button', { name: 'Show sessions' });
    await expect(toggle.locator('.dot')).toHaveCount(0);
    agent.push(other.sessionId, { sessionUpdate: 'state_update', state: 'requires_action' });
    await expect(toggle.locator('.dot')).toHaveCount(1);
    await home.click();
    await expect(page.locator('app-landing-page')).toBeVisible();
    await settled(page, agent);
  });

  test('picking a session closes the drawer and leaves the composer usable', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Mission Control' });
    const show = nav.getByRole('button', { name: 'Show sessions' });
    const drawer = page.getByRole('dialog', { name: 'Sessions' });
    const back = drawer.getByRole('button', { name: 'Back', exact: true });
    const brand = nav.getByText('Mission Control');
    await expect(brand).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => brand.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(show).toHaveText('Sessions');
    await expect(show).toBeInViewport({ ratio: 1 });
    await expect(nav.getByRole('link', { name: 'Settings' })).toBeInViewport({ ratio: 1 });
    await expect(drawer).toBeHidden();
    await show.tap();
    await expect(drawer).toHaveCSS('width', '320px');
    await expect(drawer.getByRole('heading', { name: 'Sessions' })).toBeVisible();
    await expect(back).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(show).toBeFocused();

    await show.tap();
    const conn = new Rail(page).connection('fake-v2');
    await conn.nameLabel.tap();
    await conn.folderRow('/home/user').tap();
    const project = conn.project('agent-mission-control');
    await project.labelText.tap();
    await expect(drawer).toBeVisible();
    await expect(page).toHaveURL('/');
    await project.sessionRow('Fix auth bug').tap();
    await expect(drawer).toBeHidden();
    const session = new SessionPage(page);
    await expect(session.composer.textarea).toBeEditable();
    // Title and session actions share the first row. Status, cost and all
    // transcript controls share the second, even at 320px.
    const title = (await session.renameButton.boundingBox())!;
    const actions = (await session.actionsButton.boundingBox())!;
    const newSession = (await session.newSessionLink.boundingBox())!;
    expect(actions.y).toBe(title.y);
    expect(newSession.y).toBe(title.y);
    expect(actions.x).toBeGreaterThan(title.x);
    expect(newSession.x).toBeGreaterThan(actions.x);
    const status = session.activityPill.getByText('Idle', { exact: true });
    await expect(status).toBeInViewport({ ratio: 1 });
    const label = (await status.boundingBox())!;
    expect(label.y).toBeGreaterThan(title.y + title.height);
    const controls = page.locator('app-session-header').getByRole('group', {
      name: 'Transcript controls',
    });
    await expect(session.costLabel).toHaveText(/^\$\d+\.\d\d$/);
    await expect(session.costLabel).toBeInViewport({ ratio: 1 });
    const cost = (await session.costLabel.boundingBox())!;
    const tools = (await controls.boundingBox())!;
    expect(label.x + label.width).toBeLessThan(cost.x);
    expect(cost.x + cost.width).toBeLessThan(tools.x);
    expect(cost.y).toBeGreaterThan(tools.y);
    expect(cost.y + cost.height).toBeLessThan(tools.y + tools.height);
    expect(label.y).toBeGreaterThan(tools.y);
    expect(label.y + label.height).toBeLessThan(tools.y + tools.height);
    await expect(controls).toBeInViewport({ ratio: 1 });
    await expect(controls.getByRole('button', { name: 'Previous prompt' })).toBeVisible();
    await expect(controls.getByRole('button', { name: 'Next prompt' })).toBeVisible();
    const expand = controls.getByRole('button', { name: 'Expand all' });
    await expand.tap();
    await expect(new Transcript(page).toolCallRow('Read src/auth/login.ts')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(session.composer.textarea).not.toHaveAttribute('placeholder', /paste images/);
    await session.composer.type('A draft from my phone');
    // Check the action without a Playwright click scrolling it into view.
    await page.setViewportSize({ width: 320, height: 420 });
    await expect(session.composer.send).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Session actions' })).toBeInViewport({
      ratio: 1,
    });

    await page.setViewportSize({ width: 320, height: 680 });
    await show.tap();
    await back.tap();
    await expect(show).toBeFocused();
    await expect(session.composer.textarea).toHaveValue('A draft from my phone');

    await show.tap();
    await drawer.getByRole('link', { name: 'Settings' }).tap();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(drawer).toBeHidden();
    await page.goBack();
    await expect(session.composer.textarea).toHaveValue('A draft from my phone');
    await expect(drawer).toBeHidden();

    allow.socketClose();
    await page.reload();
    await expect(session.composer.textarea).toHaveValue('A draft from my phone');
    await expect(drawer).toBeHidden();
    await settled(page, agent);
  });
});
