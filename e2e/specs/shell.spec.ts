import { test, expect, settled } from '../fixtures';
import type { Locator, Page } from '@playwright/test';
import { seed } from '../support/seed';

/**
 * The shell around the routed screens: the rail's visibility toggle, the
 * resize handle (keyboard and pointer) with its size bounds, and the narrow
 * viewport where the rail becomes a drawer over a backdrop. Visibility and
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

  test('a narrow viewport turns the rail into a drawer over a backdrop', async ({
    page,
    agent,
  }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    const backdrop = page.locator('.drawer-backdrop');
    await expect(backdrop).toBeVisible();
    // A drawer cannot be resized; the backdrop closes it.
    await expect(page.locator('.resize-handle')).toBeHidden();
    await backdrop.click();
    await expect(railPane(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Show sessions' })).toBeVisible();
    // Wide again: the rail is a sidebar once more, still hidden until shown.
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(backdrop).toHaveCount(0);
    await page.getByRole('button', { name: 'Show sessions' }).click();
    await expect(railPane(page)).toBeVisible();
    await expect(page.locator('.resize-handle')).toBeVisible();
    await settled(page, agent);
  });
});
