import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import { menu } from '../pages/menu';
import type { Locator } from '@playwright/test';

/** A 1×1 PNG: the smallest image the picker accepts. */
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * Composer and turns: send, stop, the slash popover, Enter/Ctrl+Enter
 * modes, input sizing, the per-session image queue, capability gating, and
 * prompt failures. The drafts themselves live in drafts.spec.ts.
 */
test.describe('composer and turns', () => {
  test('send delivers the prompt text and the turn completes', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.type('hello agent');
    await session.composer.send.click();
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/prompt')).toBe(1);
    const prompt = agent.log
      .entries()
      .find((entry) => entry.dir === 'in' && entry.method === 'session/prompt');
    expect((prompt?.params as { prompt?: unknown[] } | undefined)?.prompt).toEqual([
      { type: 'text', text: 'hello agent' },
    ]);
  });

  test('stop cancels the running turn', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.send_('stop this turn');
    await expect(session.composer.stop).toBeVisible();
    await session.composer.stop.click();
    await expect(session.composer.stop).toHaveText(/Stopping/);
    // The fake keeps running to its permission; answer it and the turn ends.
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/cancel')).toBe(1);
  });

  test('the slash popover lists commands and inserts them', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.type('/');
    await expect(session.composer.slashPopover).toBeVisible();
    await expect(session.composer.slashOption('init')).toContainText('Initialize a new project');
    await expect(session.composer.slashOption('compact')).toContainText(
      'Compact the conversation context',
    );
    await session.composer.slashOption('plan').click();
    await expect(session.composer.textarea).toHaveValue('/plan ');
    await expect(session.composer.slashPopover).toBeHidden();
    await settled(page, agent);
  });

  test('Enter inserts a line when Enter-to-send is off; Ctrl+Enter sends', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { prefs: { enterToSend: false } });
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.type('first line');
    await session.composer.textarea.press('Enter');
    await expect(session.composer.textarea).toHaveValue(/first line\n/);
    const mark = agent.log.mark();
    await session.composer.textarea.press('Control+Enter');
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
    // Exactly one prompt: the plain Enter sent nothing.
    expect(agent.log.count('session/prompt', mark)).toBe(1);
    const prompt = agent.log
      .entries()
      .filter((entry) => entry.dir === 'in' && entry.method === 'session/prompt')
      .at(-1);
    expect(
      (prompt?.params as { prompt?: { text?: string }[] } | undefined)?.prompt?.[0]?.text,
    ).toContain('first line');
  });

  test('image attachments ride along on the prompt', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.fileInput.setInputFiles({
      name: 'pixel.png',
      mimeType: 'image/png',
      buffer: PIXEL_PNG,
    });
    await expect(session.composer.thumbs.first()).toBeVisible();
    await session.composer.type('see this pixel');
    await session.composer.send.click();
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
    const prompt = agent.log
      .entries()
      .find((entry) => entry.dir === 'in' && entry.method === 'session/prompt');
    const blocks = (prompt?.params as { prompt?: { type: string }[] } | undefined)?.prompt ?? [];
    expect(blocks.map((block) => block.type)).toEqual(['text', 'image']);
  });

  test('an agent without image prompts hides the attach control', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v1-minimal' }] });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v1-minimal');
    await conn.expand();
    const project = conn.project('notes');
    await project.expand();
    await project.newSessionLink.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await expect(session.composer.attachButton).toBeHidden();
    await expect(session.composer.noImagesHint).toBeVisible();
    await settled(page, agent);
  });

  test('a disconnect keeps the attach button and blames no agent', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await expect(session.composer.attachButton).toBeVisible();

    // The socket drops. The handshake's answer is remembered through the
    // outage: the attach button stays — attachments queue in this tab until
    // the send — and no hint claims the agent stopped accepting images.
    agent.faults.dropSockets('now');
    const conn = new Rail(page).connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(session.composer.attachButton).toBeVisible();
    await expect(session.composer.noImagesHint).toHaveCount(0);
    await expect(session.composer.send).toBeDisabled();
    await expect(conn.row).toHaveAttribute('title', /Connected/i);
    await settled(page, agent);
  });

  test('a v1 agent blocks the send while it works and buffers the draft', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v1', connectionName: 'fake-v1' });
    const session = new SessionPage(page);
    await session.composer.send_('busy turn');
    await expect(session.composer.disabledNote).toContainText(
      'cannot receive a prompt while it is working',
    );
    // The send waits; the input does not. The next message is typed ahead as
    // a draft, and Enter neither sends nor clears it.
    await expect(session.composer.textarea).toBeEnabled();
    await session.composer.type('typed ahead');
    await session.composer.textarea.press('Enter');
    await expect(session.composer.textarea).toHaveValue('typed ahead');
    expect(agent.log.count('session/prompt')).toBe(1);
    // The turn ends, the block lifts, and the buffered words go out.
    await session.permission.option('Allow once').click();
    await expect(session.composer.disabledNote).toHaveCount(0);
    await session.composer.send.click();
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    const second = agent.log
      .entries()
      .filter((entry) => entry.dir === 'in' && entry.method === 'session/prompt')
      .at(-1);
    expect(
      (second?.params as { prompt?: { text?: string }[] } | undefined)?.prompt?.[0]?.text,
    ).toBe('typed ahead');
    await settled(page, agent);
  });

  test('stop ends a v1 turn and the buffered draft sends right after', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v1', connectionName: 'fake-v1' });
    const session = new SessionPage(page);
    await session.composer.send_('a turn to stop');
    // The next message is buffered while the turn runs…
    await session.composer.type('buffered for after the stop');
    await session.composer.stop.click();
    await expect(session.composer.stop).toHaveText(/Stopping/);
    // The fake keeps running to its permission; answer it and the turn ends.
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    // …and Stop leaves it in the input, ready to go out immediately.
    await expect(session.composer.textarea).toHaveValue('buffered for after the stop');
    await session.composer.send.click();
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    expect(agent.log.count('session/cancel')).toBe(1);
    expect(agent.log.count('session/prompt')).toBe(2);
    await settled(page, agent);
  });

  test('a failed prompt surfaces inline only in its session', async ({ page, agent }) => {
    await seed(page, agent);
    agent.faults.error('session/prompt', {
      code: -32603,
      message: 'Internal error',
      data: { details: 'thread/items/list is not supported yet' },
    });
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.send_('this will fail');
    await expect(session.composer.sendErrorBadge).toHaveText(
      'Internal error (code -32603) — thread/items/list is not supported yet',
    );

    await session.newSessionLink.click();
    await expect(session.crumb('Untitled')).toBeVisible();
    await expect(session.composer.textarea).toBeEnabled();
    await expect(session.composer.sendErrorBadge).toHaveCount(0);
    await settled(page, agent);
  });

  test('a v1 agent that refuses a prompt as busy offers Stop and gives the words back', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    agent.faults.error(
      'session/prompt',
      { code: -32603, message: 'Session already has an active ACP prompt: s' },
      { once: true },
    );
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v1', connectionName: 'fake-v1' });
    const session = new SessionPage(page);
    await session.composer.send_('are you there');
    await expect(session.composer.sendErrorBadge).toContainText('active ACP prompt');
    // The agent says busy while nothing is visible: Stop is offered, the
    // refused message is not left in the transcript, and the text returns.
    await expect(session.composer.stop).toBeVisible();
    await expect(session.composer.stop).toBeEnabled();
    await expect(session.composer.textarea).toHaveValue('are you there');
    await expect(session.composer.textarea).toBeEnabled();
    await expect(new Transcript(page).userMessage('are you there')).toHaveCount(0);

    // Stop is a cancel whose outcome nobody reports: it settles back to Send.
    await session.composer.stop.click();
    await expect(session.composer.send).toBeVisible({ timeout: 10_000 });
    expect(agent.log.count('session/cancel')).toBe(1);

    await session.composer.send.click();
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await expect(new Transcript(page).userMessage('are you there')).toHaveCount(1);
    await settled(page, agent);
  });

  test('a refusal on a v2 agent does not offer Stop', async ({ page, agent }) => {
    await seed(page, agent);
    agent.faults.error('session/prompt', { code: -32001, message: 'oracle: model offline' });
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.send_('this will fail');
    await expect(session.composer.sendErrorBadge).toContainText('model offline');
    await expect(session.composer.stop).toHaveCount(0);
    await expect(session.composer.textarea).toHaveValue('this will fail');
    await settled(page, agent);
  });

  test('the session menu can cancel a turn the tab cannot see', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.actionsButton.click();
    await menu(page).item('Cancel current turn').click();
    await expect.poll(() => agent.log.count('session/cancel')).toBe(1);
    await settled(page, agent);
  });

  test('Send and Stop are one button box, the height of the pills beside it', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const box = async (locator: Locator) => {
      const found = await locator.boundingBox();
      if (!found) throw new Error('button not laid out');
      return found;
    };
    const send = await box(session.composer.send);
    const pill = await box(page.locator('app-composer .pill-btn').first());
    expect(Math.abs(send.height - pill.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(send.y - pill.y)).toBeLessThanOrEqual(1);

    await session.composer.send_('hold here');
    await expect(session.composer.stop).toBeVisible();
    const stop = await box(session.composer.stop);
    expect(stop).toEqual(send);
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
  });

  test('a prompt sent while a turn runs is queued and badged until acknowledged', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    // The first turn is held at its permission card.
    await session.composer.send_('a busy turn');
    await expect(session.composer.stop).toBeVisible();
    // A v2 agent queues a second prompt mid-turn: the message lands locally
    // with a badge marking it as held.
    await session.composer.type('a queued turn');
    await session.composer.textarea.press('Enter');
    const queuedBadge = page.locator('.msg.user .badge', { hasText: 'queued' });
    await expect(queuedBadge).toBeVisible();
    // Both turns ask permission: answer them both.
    await session.permission.option('Allow once').click();
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    // Both prompts were sent once each…
    expect(agent.log.count('session/prompt')).toBe(2);
    // …and the acknowledged one no longer carries the badge.
    await expect(queuedBadge).toHaveCount(0);
    await settled(page, agent);
  });

  test('the input sizes to its text and returns to one line once sent', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await expect.poll(() => session.composer.height()).toBeLessThan(50);
    await session.composer.type('line after line\n'.repeat(12));
    await expect.poll(() => session.composer.height()).toBeGreaterThan(120);
    await session.composer.send.click();
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    // The sent draft is gone and the box is one line again — no stale height.
    await expect.poll(() => session.composer.height()).toBeLessThan(50);
    await settled(page, agent);
  });

  test('the input height follows the open session, not the last one visited', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.type('plenty of lines\n'.repeat(12));
    await expect.poll(() => session.composer.height()).toBeGreaterThan(120);
    // Leave the tall draft behind: nothing asks, and it stays with the session.
    await openSeededSession(page, agent, { title: 'Summarize meeting notes' });
    // The other session's empty draft shows a one-line box.
    await expect.poll(() => session.composer.height()).toBeLessThan(50);
    // Back in the first session, the draft is restored and the box is tall again.
    await openSeededSession(page, agent);
    await expect(session.composer.textarea).toHaveValue(/plenty of lines/);
    await expect.poll(() => session.composer.height()).toBeGreaterThan(120);
    await settled(page, agent);
  });

  test('queued images belong to the session they were added in', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.fileInput.setInputFiles({
      name: 'pixel.png',
      mimeType: 'image/png',
      buffer: PIXEL_PNG,
    });
    await expect(session.composer.thumbs).toHaveCount(1);
    // The queue does not follow into the next session…
    await openSeededSession(page, agent, { title: 'Summarize meeting notes' });
    await expect(session.composer.thumbs).toHaveCount(0);
    // …but it is where it was left, and rides along on that session's prompt.
    await openSeededSession(page, agent);
    await expect(session.composer.thumbs).toHaveCount(1);
    await session.composer.type('here, look');
    await session.composer.send.click();
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
    const prompt = agent.log
      .entries()
      .filter((entry) => entry.dir === 'in' && entry.method === 'session/prompt')
      .at(-1);
    const blocks = (prompt?.params as { prompt?: { type: string }[] } | undefined)?.prompt ?? [];
    expect(blocks.map((block) => block.type)).toEqual(['text', 'image']);
  });
});
