import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { LandingPage } from '../pages/landing';
import { SessionPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/**
 * The home page: what a return visit reads first. Sessions that need input
 * or are running head the page, recents follow, and "Start in…" offers the
 * most recently used directories as one-click starts. Nothing here creates
 * a session unless a start is clicked.
 */
test.describe('the home page', () => {
  test('recents lead the page, name their connection and directory, and open in place', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const home = new LandingPage(page);
    await expect(home.recent.first()).toContainText('Fix auth bug');
    await expect(home.recent.first()).toContainText('fake-v2 · agent-mission-control');
    const mark = agent.log.mark();
    await home.recent.first().click();
    await expect(new SessionPage(page).composer.textarea).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/new', mark)).toBe(0);
  });

  test('a session that needs input heads the page, whatever this tab shows', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    // Learn one session's id by opening it, then leave it behind and make
    // the agent report it waiting.
    const waiting = await openSeededSession(page, agent, {
      title: 'Refactor transcript rendering',
    });
    await openSeededSession(page, agent);
    agent.push(waiting.sessionId, { sessionUpdate: 'state_update', state: 'requires_action' });
    // In-app navigation: a reload is a fresh app with no activity knowledge.
    await new Rail(page).brandLink.click();
    const home = new LandingPage(page);
    await expect(home.needsInput).toHaveCount(1);
    await expect(home.needsInput.first()).toContainText('Refactor transcript rendering');
    // The row opens the waiting session.
    await home.needsInput.first().click();
    await expect(new SessionPage(page).composer.textarea).toBeVisible();
    await settled(page, agent);
  });

  test('a session the agent reports running is listed as running', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const other = await openSeededSession(page, agent, { title: 'Fix auth bug' });
    await openSeededSession(page, agent, { title: 'Refactor transcript rendering' });
    agent.push(other.sessionId, { sessionUpdate: 'state_update', state: 'running' });
    await new Rail(page).brandLink.click();
    const home = new LandingPage(page);
    await expect(home.running).toHaveCount(1);
    await expect(home.running.first()).toContainText('Fix auth bug');
    await settled(page, agent);
  });

  test('Start in… starts a session in that directory in one click', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const home = new LandingPage(page);
    const amc = home.startIn.filter({ hasText: 'agent-mission-control' }).first();
    await expect(amc).toBeVisible();
    const mark = agent.log.mark();
    await amc.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await expect(page).toHaveURL(/\/d\/%2Fhome%2Fuser%2Fagent-mission-control\/s\//);
    await settled(page, agent);
    expect(agent.log.count('session/new', mark)).toBe(1);
  });

  test('a connection with no sessions points at its directories', async ({ page, agent }) => {
    await seed(page, agent);
    agent.faults.respond('session/list', { sessions: [], nextCursor: null });
    await page.goto('/');
    const home = new LandingPage(page);
    await expect(home.recent).toHaveCount(0);
    await expect(home.startIn).toHaveCount(0);
    await expect(home.root).toContainText('No sessions yet');
    await expect(home.connections).toHaveCount(1);
    await home.connections.first().click();
    await expect(page).toHaveURL(/\/c\/c-e2e-1$/);
    await settled(page, agent);
  });
});
