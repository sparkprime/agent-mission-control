import { test, expect, settled } from '../fixtures';
import type { Locator, Page } from '@playwright/test';
import { seed } from '../support/seed';
import type { FakeAgentServer } from '../fake-agent/server';
import type { Profile } from '../fake-agent/wire';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import { picker } from '../pages/picker';
import { Rail } from '../pages/rail';

/** The shared persistence document's `localStorage` key. */
const DOC_KEY = 'agent-mission-control:v1';

test.describe('session options on a phone', () => {
  test.use({ viewport: { width: 320, height: 680 }, isMobile: true, hasTouch: true });

  test('one chip keeps the toolbar on one row and opens every setting', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await page.getByRole('button', { name: 'Show sessions' }).tap();
    await openSeededSession(page, agent);

    const { composer, permission } = new SessionPage(page);
    const chip = page.getByRole('button', { name: 'Options', exact: true });
    const panel = page.getByRole('region', { name: 'Session options' });
    const toolbar = page.getByRole('toolbar', { name: 'Session configuration' });
    const expectOneRow = async (action: Locator) => {
      for (const control of [composer.attachButton, chip, action]) {
        await expect(control).toBeInViewport({ ratio: 1 });
      }
      const [attach, options, send] = await Promise.all(
        [composer.attachButton, chip, action].map((control) => control.boundingBox()),
      );
      expect(attach?.y).toBe(options?.y);
      expect(options?.y).toBe(send?.y);
    };
    const expectAboveChip = async () => {
      await expect(panel).toBeInViewport({ ratio: 1 });
      const bounds = (await panel.boundingBox())!;
      const anchor = (await chip.boundingBox())!;
      expect(anchor.y - bounds.y - bounds.height).toBeCloseTo(4, 0);
      expect(bounds.x).toBeLessThan(anchor.x + anchor.width);
      expect(bounds.x + bounds.width).toBeGreaterThan(anchor.x);
    };

    await expect(toolbar.getByRole('button')).toHaveCount(1);
    await expectOneRow(composer.send);
    await chip.tap();
    await expect(chip).toHaveAttribute('aria-expanded', 'true');
    await expectAboveChip();
    await expect(panel.getByRole('button', { name: 'Model Sonnet 4' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Effort Medium' })).toBeVisible();
    const mode = panel.getByRole('button', { name: 'Mode Build' });
    await mode.tap();
    await expect(panel.getByRole('option', { name: 'Build' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expectAboveChip();
    await panel.getByRole('button', { name: 'Back' }).tap();
    await expect(mode).toBeFocused();
    await mode.tap();
    await page.keyboard.press('Escape');
    await expect(mode).toBeFocused();
    await mode.tap();
    await panel.getByRole('option', { name: 'Plan' }).tap();
    await expect(panel).toBeHidden();
    await expect(chip).toBeFocused();
    await chip.tap();
    await expect(panel.getByRole('button', { name: 'Mode Plan' })).toBeVisible();
    const autoCompact = panel.getByRole('switch', { name: 'Auto-compact' });
    await autoCompact.tap();
    await expect(autoCompact).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await expect(chip).toBeFocused();

    const { sessionId } = await currentOpenSession(page);
    const longModel = `OpenRouter / ${'LongModelName'.repeat(8)}`;
    agent.push(sessionId, {
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          configId: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'long',
          options: [
            { value: 'long', name: longModel },
            ...Array.from({ length: 8 }, (_, index) => ({
              value: `model-${index}`,
              name: `Model ${index}`,
            })),
          ],
        },
      ],
    });
    await chip.tap();
    const model = panel.getByRole('button', { name: `Model ${longModel}` });
    await expect(model).toBeInViewport({ ratio: 1 });
    expect(await model.evaluate((row) => row.scrollWidth)).toBeLessThanOrEqual(
      await model.evaluate((row) => row.clientWidth),
    );
    await model.tap();
    const filter = panel.getByRole('textbox', { name: 'Filter values' });
    await expect(filter).not.toBeFocused();
    await filter.fill('Model 7');
    await expect(panel.getByRole('option')).toHaveText(['Model 7']);
    await page.touchscreen.tap(4, 4);
    await expect(panel).toBeHidden();
    await expect(chip).toBeFocused();
    await expectOneRow(composer.send);
    await page.setViewportSize({ width: 390, height: 680 });
    await composer.send_('hold here');
    await expectOneRow(composer.stop);
    await permission.option('Allow once').tap();
    await settled(page, agent);
  });
});

/**
 * Config and commands: option changes round-trip through the agent, the
 * value pills and their picker (groups, filter, keyboard, booleans), the
 * command list, v1 modes, remembered models, and degradation.
 */
test.describe('config and commands', () => {
  test.beforeEach(async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
  });

  test('a select round-trips through the agent, groups and all', async ({ page, agent }) => {
    const model = picker(page).pill(/^Model:/);
    await expect(model).toHaveText(/Sonnet 4/);
    const mark = agent.log.mark();
    await model.click();
    // ACP's groups render as headings, and the current value is the checked row.
    await expect(picker(page).heading('Current')).toBeVisible();
    await expect(picker(page).option('Sonnet 4')).toHaveAttribute('aria-selected', 'true');
    await picker(page).option('Opus 4').click();
    await expect(model).toHaveText(/Opus 4/);
    await settled(page, agent);
    expect(agent.log.count('session/set_config_option', mark)).toBe(1);
    const call = lastCall(agent, 'session/set_config_option');
    expect(call?.params).toMatchObject({ configId: 'model', value: 'claude-opus-4' });
  });

  test("the model picker heads the list with the connection's recent picks", async ({
    page,
    agent,
  }) => {
    const model = picker(page).pill(/^Model:/);
    // Two picks, newest last: Opus 4, then GPT-5.
    await model.click();
    await picker(page).option('Opus 4').click();
    await expect(model).toHaveText(/Opus 4/);
    await model.click();
    await picker(page).option('GPT-5').click();
    await expect(model).toHaveText(/GPT-5/);
    await settled(page, agent);
    await model.click();
    const panel = picker(page).panel();
    await expect(panel).toBeVisible();
    // The picks come first, newest first, above the agent's own groups; the
    // current value is not repeated among them — its own group checks it.
    await expect(panel.locator('.picker-heading').first()).toHaveText('Recent');
    await expect(panel.locator('.picker-row').first()).toHaveText(/Opus 4/);
    await expect(panel.getByRole('option', { name: 'GPT-5' })).toHaveCount(1);
    // A rule closes the recents off from the agent's own groups, and nothing
    // renders but these: the heading, the pick, the rule, then the agent's
    // Current (Sonnet 4, Opus 4) and Other (GPT-5) groups.
    const order = await panel
      .locator('.picker-list')
      .evaluate((list) =>
        [...list.children].map((child) =>
          child.classList.contains('picker-heading')
            ? 'heading'
            : child.classList.contains('picker-rule')
              ? 'rule'
              : child.classList.contains('picker-row')
                ? 'row'
                : 'other',
        ),
      );
    expect(order).toEqual(['heading', 'row', 'rule', 'heading', 'row', 'row', 'heading', 'row']);
    // A recent row picks like any other.
    await panel.locator('.picker-row').first().click();
    await expect(model).toHaveText(/Opus 4/);
    await settled(page, agent);
  });

  test('the model pill gets half again the width budget of the others', async ({ page }) => {
    // A pill truncates at its width budget, and model names run long
    // ("OpenRouter / …"), so the model pill's budget must outgrow the rest.
    const maxWidth = (locator: Locator) =>
      locator.evaluate((el) => parseFloat(getComputedStyle(el).maxWidth));
    const model = await maxWidth(picker(page).pill(/^Model:/));
    const effort = await maxWidth(picker(page).pill(/^Effort:/));
    expect(model / effort).toBeCloseTo(1.5, 1);
  });

  test('a model picked once is the default for new sessions on that connection', async ({
    page,
    agent,
  }) => {
    const model = picker(page).pill(/^Model:/);
    await model.click();
    await picker(page).option('Opus 4').click();
    await expect(model).toHaveText(/Opus 4/);
    await settled(page, agent);
    const mark = agent.log.mark();
    agent.faults.delay('session/set_config_option', 2500, { once: true });
    const opening = newSessionInOpenProject(page, agent);
    await expect.poll(() => agent.log.count('session/set_config_option', mark)).toBe(1);
    const call = lastCall(agent, 'session/set_config_option');
    const { sessionId } = call?.params as { sessionId: string };
    agent.push(sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'creation-message',
      content: [{ type: 'text', text: 'Arrived before the session page opened' }],
    });
    await opening;
    // The create itself reported the agent's default; the remembered model
    // was sent right after it, so the session is born on Opus 4.
    expect(agent.log.count('session/new', mark)).toBe(1);
    expect(call?.params).toMatchObject({ configId: 'model', value: 'claude-opus-4' });
    await expect(picker(page).pill(/^Model:/)).toHaveText(/Opus 4/);
    await expect(
      new Transcript(page).agentMessage('Arrived before the session page opened'),
    ).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/resume', mark)).toBe(0);
  });

  test('a remembered model the agent no longer offers is dropped, not applied', async ({
    page,
    agent,
    allow,
  }) => {
    // A stale pick — a model this agent has never offered — sits in the
    // list, as one left behind by an older agent version would.
    await page.evaluate((key) => {
      const doc = JSON.parse(localStorage.getItem(key) ?? '{}');
      doc.recentModels = { 'c-e2e-1': [{ configId: 'model', value: 'claude-3-opus' }] };
      localStorage.setItem(key, JSON.stringify(doc));
    }, DOC_KEY);
    // The reload closes the app's socket before the new page reconnects.
    allow.socketClose();
    await page.reload();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    const mark = agent.log.mark();
    await newSessionInOpenProject(page, agent);
    // Never sent: only a value the create response lists is applied, so the
    // session starts and stays on the agent's default.
    expect(agent.log.count('session/set_config_option', mark)).toBe(0);
    await expect(picker(page).pill(/^Model:/)).toHaveText(/Sonnet 4/);
    // The create response proved the pick dead, so it left the list.
    const stored = await page.evaluate((key) => {
      const doc: { recentModels?: Record<string, unknown> } = JSON.parse(
        localStorage.getItem(key) ?? '{}',
      );
      return doc.recentModels ?? {};
    }, DOC_KEY);
    expect(stored['c-e2e-1']).toBeUndefined();
    await settled(page, agent);
  });

  test("a new session keeps the agent's default when the agent refuses the remembered model", async ({
    page,
    agent,
  }) => {
    const model = picker(page).pill(/^Model:/);
    await model.click();
    await picker(page).option('Opus 4').click();
    await expect(model).toHaveText(/Opus 4/);
    await settled(page, agent);
    agent.faults.error('session/set_config_option', {
      code: -32001,
      message: 'oracle: model unavailable',
    });
    await newSessionInOpenProject(page, agent);
    // The refusal is not an error the user sees: the session simply starts
    // on the agent's default, and the pick stays in the list.
    await expect(picker(page).pill(/^Model:/)).toHaveText(/Sonnet 4/);
    const model2 = picker(page).pill(/^Model:/);
    await model2.click();
    await expect(picker(page).panel().locator('.picker-heading').first()).toHaveText('Recent');
    await expect(picker(page).panel().locator('.picker-row').first()).toHaveText(/Opus 4/);
    await settled(page, agent);
  });

  test('the mode pill picks a mode through the picker (v2)', async ({ page, agent }) => {
    const mode = picker(page).pill(/^Mode:/);
    await expect(mode).toHaveText(/Build/);
    const mark = agent.log.mark();
    await mode.click();
    await picker(page).option('Plan').click();
    await expect(mode).toHaveText(/Plan/);
    await settled(page, agent);
    expect(agent.log.count('session/set_config_option', mark)).toBe(1);
    const call = lastCall(agent, 'session/set_config_option');
    expect(call?.params).toMatchObject({ configId: 'mode', value: 'plan' });
  });

  test('the picker moves with the arrows and picks with Enter', async ({ page, agent }) => {
    const mode = picker(page).pill(/^Mode:/);
    const mark = agent.log.mark();
    await mode.click();
    // The cursor starts on the current value (Build); one step down is Plan.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(mode).toHaveText(/Plan/);
    await settled(page, agent);
    expect(agent.log.count('session/set_config_option', mark)).toBe(1);
    const call = lastCall(agent, 'session/set_config_option');
    expect(call?.params).toMatchObject({ configId: 'mode', value: 'plan' });
  });

  test('a long list grows a filter that narrows it', async ({ page, agent }) => {
    const { sessionId } = await currentOpenSession(page);
    const values = Array.from({ length: 10 }, (_, i) => ({ value: `m${i}`, name: `Model ${i}` }));
    agent.push(sessionId, {
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          configId: 'model',
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'm3',
          options: values,
        },
      ],
    });
    const list = picker(page);
    await list.pill(/^Model:/).click();
    await expect(list.options()).toHaveCount(10);
    await expect(list.filter()).toBeVisible();
    await list.filter().fill('Model 8');
    await expect(list.options()).toHaveCount(1);
    const mark = agent.log.mark();
    await list.option('Model 8').click();
    await settled(page, agent);
    expect(agent.log.count('session/set_config_option', mark)).toBe(1);
    expect(lastCall(agent, 'session/set_config_option')?.params).toMatchObject({
      configId: 'model',
      value: 'm8',
    });
  });

  test('booleans are switches', async ({ page, agent }) => {
    const autoCompact = page.getByRole('switch', { name: 'Auto-compact' });
    await expect(autoCompact).toHaveAttribute('aria-checked', 'true');
    const mark = agent.log.mark();
    await autoCompact.click();
    await expect(autoCompact).toHaveAttribute('aria-checked', 'false');
    await settled(page, agent);
    expect(agent.log.count('session/set_config_option', mark)).toBe(1);
    const call = lastCall(agent, 'session/set_config_option');
    expect(call?.params).toMatchObject({ configId: 'auto_compact', type: 'boolean', value: false });
  });

  test('commands are advertised in the slash popover', async ({ page, agent }) => {
    const session = new SessionPage(page);
    await session.composer.type('/');
    await expect(session.composer.slashOption('init')).toContainText('Initialize a new project');
    await expect(session.composer.slashOption('plan')).toContainText('execution plan');
    await expect(session.composer.slashOption('compact')).toContainText('Compact the conversation');
    await settled(page, agent);
  });

  test('an agent with no config options renders no controls', async ({ page, agent, allow }) => {
    await seed(page, agent);
    // The patch applies at the next initialize: reload to reconnect.
    agent.capabilities('v2', { configOptions: false });
    // The reload closes the app's socket before the new page reconnects.
    allow.socketClose();
    await page.goto('/');
    await openSeededSession(page, agent);
    await expect(picker(page).pill(/^Mode:/)).toHaveCount(0);
    await expect(picker(page).pill(/^Model:/)).toHaveCount(0);
    await expect(page.getByRole('switch', { name: 'Auto-compact' })).toHaveCount(0);
    await settled(page, agent);
  });

  test('an unknown option type renders no control but keeps the rest', async ({ page, agent }) => {
    const opened = await currentOpenSession(page);
    agent.push(opened.sessionId, {
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          configId: 'mode',
          id: 'mode',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          currentValue: 'build',
          options: [
            { value: 'build', name: 'Build' },
            { value: 'plan', name: 'Plan' },
          ],
        },
        {
          configId: 'weird',
          id: 'weird',
          name: 'Weird Option',
          category: 'weird',
          type: 'colour',
          currentValue: 'red',
        },
      ],
    });
    // The known controls still render…
    await expect(picker(page).pill(/^Mode:/)).toBeVisible();
    // …and the unknown type is preserved in state but renders nothing.
    await expect(page.locator('.config-bar').getByText('Weird Option')).toHaveCount(0);
    await settled(page, agent);
  });

  test('a failing set_config_option rolls the pill back', async ({ page, agent }) => {
    agent.faults.error('session/set_config_option', {
      code: -32000,
      message: 'oracle: config rejected',
    });
    const mode = picker(page).pill(/^Mode:/);
    await mode.click();
    await picker(page).option('Plan').click();
    const session = new SessionPage(page);
    await expect(session.composer.sendErrorBadge).toContainText('config rejected');
    // Rolled back to the agent's value.
    await expect(mode).toHaveText(/Build/);
    await settled(page, agent);
  });
});

test.describe('config and commands (v1 modes)', () => {
  const profile: Profile = 'v1';

  test('v1 modes render as a pill routed to session/set_mode', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile });
    const mode = picker(page).pill(/^Mode:/);
    await expect(mode).toHaveText(/Build/);
    const mark = agent.log.mark();
    await mode.click();
    await picker(page).option('Plan').click();
    await expect(mode).toHaveText(/Plan/);
    await settled(page, agent);
    // Modes route to session/set_mode, never set_config_option.
    expect(agent.log.count('session/set_mode', mark)).toBe(1);
    expect(agent.log.count('session/set_config_option', mark)).toBe(0);
  });
});

/** The last app → agent request with this method (this test's own call). */
function lastCall(agent: FakeAgentServer, method: string) {
  return [...agent.log.entries()]
    .reverse()
    .find((entry) => entry.dir === 'in' && entry.method === method);
}

/**
 * Create a new session in the open session's project, over the rail's
 * per-project New session link, and wait for the composer.
 */
async function newSessionInOpenProject(page: Page, agent: FakeAgentServer): Promise<void> {
  const cwd = decodeURIComponent(page.url().match(/\/d\/([^/?]+)/)?.[1] ?? '');
  if (!cwd) throw new Error('no session is open');
  const rail = new Rail(page);
  const conn = rail.connection('fake-v2');
  await conn.expand();
  const project = conn.project(cwd.split('/').filter(Boolean).pop() ?? '');
  await project.newSessionLink.click();
  const session = new SessionPage(page);
  await session.composer.textarea.waitFor({ state: 'visible' });
  await settled(page, agent);
}

/** The open session's id, read back from the URL. */
async function currentOpenSession(page: Page): Promise<{ sessionId: string }> {
  const href = await page.evaluate(() => location.href);
  const sessionId = new URL(href).pathname.match(/\/s\/([^/]+)/)?.[1] ?? '';
  if (!sessionId) throw new Error('no session is open');
  return { sessionId };
}
