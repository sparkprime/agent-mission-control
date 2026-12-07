import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { SessionPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/** A 1×1 PNG: the smallest image the picker accepts. */
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * Composer and turns: send, stop, the slash popover, Enter/Ctrl+Enter
 * modes, input sizing, the per-session image queue and its leave guard,
 * capability gating, and prompt failures.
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

  test('a v1 agent explains why sending is disabled while it works', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v1', connectionName: 'fake-v1' });
    const session = new SessionPage(page);
    await session.composer.send_('busy turn');
    await expect(session.composer.disabledNote).toContainText(
      'cannot receive a prompt while it is working',
    );
    await expect(session.composer.textarea).toBeDisabled();
    await session.permission.option('Allow once').click();
    await expect(session.composer.textarea).toBeEnabled();
    await settled(page, agent);
  });

  test('a failed prompt surfaces inline', async ({ page, agent }) => {
    await seed(page, agent);
    agent.faults.error('session/prompt', { code: -32001, message: 'oracle: model offline' });
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.composer.send_('this will fail');
    await expect(session.composer.sendErrorBadge).toContainText('model offline');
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
    // Leave the tall draft behind: the guard asks, the answer is yes.
    page.once('dialog', (dialog) => void dialog.accept());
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
    page.once('dialog', (dialog) => void dialog.accept());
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

  test('leaving with unsent text or queued images asks first', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    // Visit both sessions first so both rail rows are rendered for the raw
    // clicks below: the flow expands only as far as the session it opens.
    await openSeededSession(page, agent, { title: 'Summarize meeting notes' });
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const rail = new Rail(page);
    const other = rail.connection('fake-v2').sessionRow('Summarize meeting notes');
    // The guard's window.confirm blocks the page: answer from the test, in order.
    const answers: boolean[] = [];
    const messages: string[] = [];
    page.on('dialog', (dialog) => {
      messages.push(dialog.message());
      void (answers.shift() ? dialog.accept() : dialog.dismiss());
    });

    // A text draft: saying no keeps the session — and the draft — open.
    await session.composer.type('unsent words');
    const before = page.url();
    answers.push(false);
    await other.click();
    await expect(session.composer.textarea).toHaveValue('unsent words');
    expect(page.url()).toBe(before);
    // Saying yes leaves; the draft stays in the store, not the input.
    answers.push(true);
    await other.click();
    await expect(session.composer.textarea).toHaveValue('');

    // Images without any text ask too.
    await session.composer.fileInput.setInputFiles({
      name: 'pixel.png',
      mimeType: 'image/png',
      buffer: PIXEL_PNG,
    });
    await expect(session.composer.thumbs).toHaveCount(1);
    answers.push(false);
    await rail.connection('fake-v2').sessionRow('Fix auth bug').click();
    await expect(session.composer.thumbs).toHaveCount(1);

    // Three guards asked, all about the same unsent message.
    expect(messages.length).toBe(3);
    expect(messages.every((message) => message.includes('unsent message'))).toBe(true);
    await settled(page, agent);
  });
});
