import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import type { Page } from '@playwright/test';
import type { FakeAgentServer } from '../fake-agent/server';
import { Rail } from '../pages/rail';
import { SessionPage, Transcript } from '../pages/session';

/**
 * Sticky-bottom scrolling: at the bottom, the view follows the output
 * of a running turn; scrolled up, it stays exactly where the user left it
 * until they come back down. A reading position survives a replayed model
 * by entity key. Runs on a session grown with `agent.appendHistory`, so the
 * long-task budgets are raised for the replay.
 */

/** Appended turns: enough history that the transcript overflows the viewport. */
const TURNS = 25;

/** Open the seeded session grown with a large history, waited to its bottom. */
async function openLongSession(
  page: Page,
  agent: FakeAgentServer,
): Promise<{ session: SessionPage; transcript: Transcript; rail: Rail }> {
  await seed(page, agent);
  await page.goto('/');
  // On a phone the rail lives behind the Sessions drawer.
  if ((page.viewportSize()?.width ?? 0) <= 900) {
    await page.getByRole('button', { name: 'Show sessions' }).tap();
  }
  const rail = new Rail(page);
  const conn = rail.connection('fake-v2');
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
  // The replayed history lands scrolled to the bottom.
  await expect.poll(() => transcript.atBottom()).toBe(true);
  return { session, transcript, rail };
}

test.describe('transcript scrolling', () => {
  test('at the bottom, the view follows the output', async ({ page, agent, allow }) => {
    // A 26-turn replay is legitimately heavy: budgets as observed.
    allow.longTasks({ perTaskMs: 2_000, totalMs: 30_000 });
    const { session, transcript } = await openLongSession(page, agent);
    await expect(transcript.jumpToLatest).toBeHidden();

    await session.composer.send_('follow the output');
    // The fake asks permission on every normal turn: answer it.
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible(); // the turn ended

    // Pinned throughout: nothing the turn streamed yanked the view off the
    // bottom, and no "Jump to latest" pill appeared.
    await expect.poll(() => transcript.atBottom()).toBe(true);
    await expect(transcript.jumpToLatest).toBeHidden();
    await settled(page, agent);
  });

  test('scrolled up, the view stays put until the user comes back down', async ({
    page,
    agent,
    allow,
  }) => {
    allow.longTasks({ perTaskMs: 2_000, totalMs: 30_000 });
    const { session, transcript } = await openLongSession(page, agent);
    const top = await transcript.scrollIntoContent();
    expect(top).toBeGreaterThan(64); // genuinely scrolled up
    const anchor = await transcript.firstVisibleKey();
    expect(anchor).toBeTruthy();
    await expect(transcript.jumpToLatest).toBeVisible();

    // A short failing turn: two entities arrive below the fold — the
    // local user message and the agent's error notice. No permission card,
    // so nothing scrolls the view but the app itself.
    await session.composer.send_('make this fail');
    await expect(session.composer.send).toBeVisible(); // the turn ended
    await expect(transcript.notice('Model provider error')).toBeVisible();

    // Where the user left it, by what they see heading the view — no yank
    // to a stale anchor, no follow to the bottom while they are reading.
    // Asserted by entity key, not by pixels: late layout (code blocks
    // highlighting) can move the raw scroll offset as the browser
    // re-anchors to hold the visible content still.
    await expect.poll(() => transcript.firstVisibleKey()).toBe(anchor);
    // …and the pill counted the entities that arrived off-screen meanwhile.
    await expect(transcript.jumpToLatest.locator('.badge')).toBeVisible();

    // Coming back down re-arms the sticky scroll: the pill goes away.
    await transcript.jumpToLatest.click();
    await expect.poll(() => transcript.atBottom()).toBe(true);
    await expect(transcript.jumpToLatest).toBeHidden();
    await settled(page, agent);
  });

  test('a replayed model restores the reading position', async ({ page, agent, allow }) => {
    allow.longTasks({ perTaskMs: 2_000, totalMs: 30_000 });
    const { transcript, rail } = await openLongSession(page, agent);
    await transcript.scrollIntoContent();
    const anchor = await transcript.firstVisibleKey();
    expect(anchor).toBeTruthy();

    // Away: another session replaces the model wholesale…
    const conn = rail.connection('fake-v2');
    const ui = conn.project('ui');
    await ui.expand();
    await ui.sessionRow('Refactor transcript rendering').click();
    await expect(
      transcript.userMessage('Split the transcript renderer into smaller components'),
    ).toBeVisible();

    // …and back: the re-open replays into a fresh model.
    await conn.project('agent-mission-control').sessionRow('Fix auth bug').click();
    await expect(
      transcript.userMessage('The auth test started failing after the last merge'),
    ).toBeVisible();

    // The reading position survived, restored by entity key.
    await expect.poll(() => transcript.firstVisibleKey()).toBe(anchor);
    await settled(page, agent);
  });
});

test.describe('transcript scrolling with the keyboard up', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('a short swipe up ends the follow, and keyboard nudges hold the view', async ({
    page,
    agent,
    allow,
  }) => {
    // A 26-turn replay is legitimately heavy: budgets as observed.
    allow.longTasks({ perTaskMs: 2_000, totalMs: 30_000 });
    const { session, transcript } = await openLongSession(page, agent);

    // Focus the composer, then raise the keyboard. Headless Chromium has
    // no keyboard, so the spec drives what the shell follows instead:
    // visual-viewport resizes. The pane left for the transcript is shorter
    // than the 48px follow band, and the view still tracks the bottom.
    await session.composer.textarea.tap();
    await page.setViewportSize({ width: 390, height: 440 });
    await expect.poll(() => transcript.atBottom()).toBe(true);

    // A short swipe up — the most a reader of the squeezed pane makes, and
    // well inside the follow band. It must disengage the follow, not merely
    // displace it: the pill shows, and the view is off the bottom to stay.
    await transcript.scroll.evaluate((el) => (el.scrollTop -= 30));
    await expect.poll(() => transcript.atBottom()).toBe(false);
    await expect(transcript.jumpToLatest).toBeVisible();

    // The keyboard resizes again (a candidate bar, an orientation nudge):
    // what used to snap a swipe inside the band back to the bottom.
    await page.setViewportSize({ width: 390, height: 432 });
    await expect.poll(() => transcript.atBottom()).toBe(false);
    await expect(transcript.jumpToLatest).toBeVisible();

    // Coming back down re-arms the follow.
    await transcript.jumpToLatest.tap();
    await expect.poll(() => transcript.atBottom()).toBe(true);
    await expect(transcript.jumpToLatest).toBeHidden();
    await settled(page, agent);
  });
});
