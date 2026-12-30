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

  test('on a phone, long session titles wrap above the connection, directory, and age', async ({
    page,
    agent,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const title = 'Group connections by host and merge their recent project directories';
    const directory = 'project-with-a-long-directory-name';
    agent.addSessions('v2', [{ cwd: '/work/' + directory, title, minutesAgo: 7 }]);
    await seed(page, agent, {
      connections: [{ profile: 'v2', name: 'Test workspace', hostAlias: 'devbox.example' }],
    });
    await page.goto('/');

    const home = new LandingPage(page);
    const row = home.recent.filter({ hasText: title });
    const heading = row.getByText(title, { exact: true });
    const details = row.locator('.entry-meta');
    await expect(details).toHaveText(
      new RegExp(String.raw`^\s*Test workspace · ${directory}\s*·\s*\d+m\s*$`),
    );
    const titleLines = await heading.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    });
    expect(titleLines).toBeGreaterThan(1);
    const [titleBox, detailsBox] = await Promise.all([
      heading.boundingBox(),
      details.boundingBox(),
    ]);
    expect(detailsBox!.y).toBeGreaterThanOrEqual(titleBox!.y + titleBox!.height);
    expect(detailsBox!.x).toBe(titleBox!.x);
    expect(detailsBox!.x + detailsBox!.width).toBeLessThanOrEqual(360);

    const shortcut = home.startIn.filter({ hasText: directory });
    await expect(shortcut).toContainText(/Test workspace\s*·\s*\d+m/);
    await expect(shortcut).not.toContainText('devbox.example');
    await settled(page, agent);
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
    await expect(amc).toContainText('fake-v2');
    const mark = agent.log.mark();
    await amc.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await expect(page).toHaveURL(/\/d\/%2Fhome%2Fuser%2Fagent-mission-control\/s\//);
    await settled(page, agent);
    expect(agent.log.count('session/new', mark)).toBe(1);
  });

  test('a connection with no sessions can start one from the rail', async ({ page, agent }) => {
    await seed(page, agent);
    agent.faults.respond('session/list', { sessions: [], nextCursor: null });
    await page.goto('/');
    const home = new LandingPage(page);
    await expect(home.recent).toHaveCount(0);
    await expect(home.startIn).toHaveCount(0);
    await expect(home.root).toContainText('No sessions yet');
    const conn = new Rail(page).connection('fake-v2');
    await conn.nameLabel.click();
    await expect(conn.newSessionInButton).toBeVisible();
    await expect(page).toHaveURL('/');
    await settled(page, agent);
  });
});
