import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import type { Profile } from '../fake-agent/wire';
import { Rail } from '../pages/rail';
import { SessionPage, Transcript } from '../pages/session';

/**
 * Long sessions: a large history opens, renders and scrolls on both
 * protocol versions, and survives a drop with a full re-replay. The history is
 * grown with `agent.appendHistory` before the session is opened, and the
 * long-task budgets are raised for the heavy replay.
 */
const TURNS = 25;
const PROFILES: Profile[] = ['v2', 'v1'];

/** Append demo turns to the seeded session before opening it. */
async function growAndOpen(
  page: import('@playwright/test').Page,
  agent: import('../fake-agent/server').FakeAgentServer,
  profile: Profile,
): Promise<{ sessionId: string }> {
  await seed(page, agent, { connections: [{ profile }] });
  await page.goto('/');
  const rail = new Rail(page);
  const conn = rail.connection(`fake-${profile}`);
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
  await session.composer.textarea.waitFor({ state: 'visible' });
  return { sessionId };
}

for (const profile of PROFILES) {
  test.describe(`long sessions (${profile})`, () => {
    test('a large history opens, renders and scrolls', async ({ page, agent, allow }) => {
      // A large replay is legitimately heavy: raise the long-task budgets
      // for this test, tightening later from what the suite observes.
      allow.longTasks({ perTaskMs: 2_000, totalMs: 30_000 });
      const { sessionId } = await growAndOpen(page, agent, profile);
      const transcript = new Transcript(page);
      // 1 seeded turn + TURNS appended, each with a user message.
      await expect(transcript.userMessage()).toHaveCount(TURNS + 1);
      // …and agent messages with markdown and code blocks.
      await expect(transcript.agentMessage()).toHaveCount(TURNS + 1);
      // Scrolled to the bottom: the last agent message is in view.
      const lastAgent = transcript.agentMessage().last();
      await expect(lastAgent).toBeVisible();
      await settled(page, agent);
      void sessionId;
    });
  });
}

test.describe('long sessions (drop and re-replay)', () => {
  test('a drop during a large replay reconnects and re-replays', async ({ page, agent, allow }) => {
    allow.longTasks({ perTaskMs: 2_000, totalMs: 30_000 });
    await seed(page, agent);
    await page.goto('/');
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
    agent.faults.dropSockets({ onMethod: 'session/resume' });
    await row.click();
    const session = new SessionPage(page);
    await expect(session.banner).toContainText('Reconnecting');
    // The reconnect backoff is jittered: real time, bounded by the
    // row turning back to Connected.
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/, {
      timeout: 20_000,
    });
    const transcript = new Transcript(page);
    await expect(transcript.userMessage()).toHaveCount(TURNS + 1);
    await expect(session.banner).toBeHidden();
    await settled(page, agent);
  });
});
