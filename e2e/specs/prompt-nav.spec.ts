import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import type { Locator, Page } from '@playwright/test';
import type { FakeAgentServer } from '../fake-agent/server';
import { Rail } from '../pages/rail';
import { SessionPage, Transcript } from '../pages/session';

/**
 * Prompt navigation: the user's own messages are the transcript's landmarks.
 * Previous / next prompt step between them (buttons and Alt+↑ / Alt+↓), and
 * a prompt lands just below the top edge of the view. Runs on a session grown
 * with `agent.appendHistory`, so the long-task budgets are raised for the
 * replay.
 */

const TURNS = 25;

async function openLongSession(
  page: Page,
  agent: FakeAgentServer,
): Promise<{ session: SessionPage; transcript: Transcript }> {
  await seed(page, agent);
  await page.goto('/');
  const conn = new Rail(page).connection('fake-v2');
  await conn.expand();
  const project = conn.project('agent-mission-control');
  await project.expand();
  const row = project.sessionRow('Fix auth bug');
  const href = await row.getAttribute('href');
  const sessionId = href?.match(/\/s\/([^/?]+)/)?.[1] ?? '';
  if (!sessionId) throw new Error('no seeded session found');
  agent.appendHistory(sessionId, TURNS);
  await row.click();
  const session = new SessionPage(page);
  const transcript = new Transcript(page);
  await session.composer.textarea.waitFor({ state: 'visible' });
  await expect.poll(() => transcript.atBottom()).toBe(true);
  return { session, transcript };
}

/** Distance of a prompt below the top edge of the scroll area, in px. */
async function offsetFromTop(transcript: Transcript, prompt: Locator): Promise<number> {
  const top = await transcript.scroll.evaluate((el) => el.getBoundingClientRect().top);
  const box = await prompt.boundingBox();
  if (!box) throw new Error('prompt is not rendered');
  return box.y - top;
}

test.describe('prompt navigation', () => {
  test('previous and next step between the user prompts', async ({ page, agent, allow }) => {
    allow.longTasks({ perTaskMs: 2_000, totalMs: 30_000 });
    const { transcript } = await openLongSession(page, agent);
    const previous = page.getByRole('button', { name: 'Previous prompt' });
    const next = page.getByRole('button', { name: 'Next prompt' });

    // At the bottom there is nothing after the last prompt.
    await expect(previous).toBeEnabled();
    await expect(next).toBeDisabled();

    await previous.click();
    const last = transcript.userMessage(`Turn ${TURNS}:`);
    await expect.poll(() => offsetFromTop(transcript, last)).toBeLessThan(40);
    expect(await offsetFromTop(transcript, last)).toBeGreaterThanOrEqual(0);
    await expect(next).toBeDisabled(); // already on the last prompt

    await previous.click();
    const before = transcript.userMessage(`Turn ${TURNS - 1}:`);
    await expect.poll(() => offsetFromTop(transcript, before)).toBeLessThan(40);
    expect(await offsetFromTop(transcript, before)).toBeGreaterThanOrEqual(0);
    await expect(next).toBeEnabled();

    await next.click();
    await expect.poll(() => offsetFromTop(transcript, last)).toBeLessThan(40);
    await settled(page, agent);
  });

  test('at the very top there is no previous prompt', async ({ page, agent, allow }) => {
    allow.longTasks({ perTaskMs: 2_000, totalMs: 30_000 });
    const { transcript } = await openLongSession(page, agent);
    await transcript.scroll.evaluate((el) => (el.scrollTop = 0));
    await expect(page.getByRole('button', { name: 'Previous prompt' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Next prompt' })).toBeEnabled();
    await settled(page, agent);
  });

  test('Alt+arrows navigate, except while a draft is being edited', async ({
    page,
    agent,
    allow,
  }) => {
    allow.longTasks({ perTaskMs: 2_000, totalMs: 30_000 });
    const { session, transcript } = await openLongSession(page, agent);
    const last = transcript.userMessage(`Turn ${TURNS}:`);

    // With text in the composer, Alt+↑ belongs to the text field.
    await session.composer.textarea.fill('a draft');
    const resting = await transcript.scrollTop();
    await page.keyboard.press('Alt+ArrowUp');
    expect(await transcript.scrollTop()).toBe(resting);

    // Emptied, it navigates.
    await session.composer.textarea.fill('');
    await page.keyboard.press('Alt+ArrowUp');
    await expect.poll(() => offsetFromTop(transcript, last)).toBeLessThan(40);
    await settled(page, agent);
  });
});
