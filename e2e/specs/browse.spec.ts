import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { BrowsePage } from '../pages/browse';
import { SessionPage } from '../pages/session';

/**
 * The browse pane: a rail click that names no session — the connection name,
 * a project label — shows the page for that node, which lists its children
 * (a directory its sessions and nested directories, a connection its
 * directories and recent sessions) and creates nothing. Sessions are created
 * only by explicit New session actions.
 */
test.describe('the browse pane', () => {
  test('the project page lists its sessions and nested directories, and creates nothing', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('agent-mission-control');
    const mark = agent.log.mark();
    await project.labelLink.click();
    const browse = new BrowsePage(page);
    await expect(page).toHaveURL(/\/c\/c-e2e-1\/d\/%2Fhome%2Fuser%2Fagent-mission-control$/);
    await expect(browse.heading).toHaveText('Project');
    await expect(browse.projectPath).toHaveText('/home/user/agent-mission-control');
    await expect(browse.crumbs).toHaveText('fake-v2›agent-mission-control');
    // The page lists the directory's own sessions, newest first.
    await expect(browse.sessionRows).toHaveCount(5);
    await expect(browse.sessionRows.first()).toContainText('Fix auth bug');
    // …and the directories nested under it, each linking to its own page.
    await expect(browse.directoryRows).toHaveCount(1);
    await expect(browse.directoryRows).toContainText('ui');
    await browse.directoryRows.first().click();
    await expect(browse.projectPath).toHaveText('/home/user/agent-mission-control/ui');
    // The New session link is here too, and nothing has been created.
    await expect(browse.newSessionButton).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/new', mark)).toBe(0);
  });

  test('the connection page lists directories and recent sessions, and offers the picker', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const mark = agent.log.mark();
    await conn.nameLink.click();
    const browse = new BrowsePage(page);
    await expect(page).toHaveURL(/\/c\/c-e2e-1$/);
    await expect(browse.heading).toHaveText('Connection');
    await expect(browse.meta.first()).toHaveText('opencode 1.4.2');
    await expect(browse.meta.last()).toHaveText(agent.url('v2'));
    // The trail carries only the connection's name, as it does one level down.
    await expect(browse.crumbs).toHaveText('fake-v2');
    await expect(browse.crumbs.locator('.crumb.title')).toHaveCSS('font-weight', '400');
    // The page lists the connection's projects, newest first…
    await expect(browse.directoryRows).toHaveCount(3);
    await expect(browse.directoryRows.first()).toContainText('agent-mission-control');
    // …and its recent sessions, newest first.
    await expect(browse.sessionRows.first()).toContainText('Fix auth bug');
    // The picker for a new session in any directory is one link away.
    await browse.newSessionInButton.click();
    await expect(page).toHaveURL(/\/settings\/add-project\/c-e2e-1/);
    await page.goBack();
    await settled(page, agent);
    expect(agent.log.count('session/new', mark)).toBe(0);
  });

  test('the rail highlights the browsed connection and directory', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('agent-mission-control');
    await project.labelLink.click();
    // The rows of the node the route addresses carry the highlight.
    await expect(conn.row).toHaveClass(/active-conn/);
    await expect(project.node).toHaveClass(/active/);
    await conn.project('notes').labelLink.click();
    await expect(project.node).not.toHaveClass(/active/);
    await expect(conn.project('notes').node).toHaveClass(/active/);
    await settled(page, agent);
  });

  test('a deep link to an unknown path degrades to a hint with a New session that creates one', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/c/c-e2e-1/d/' + encodeURIComponent('/home/user/nowhere'));
    const browse = new BrowsePage(page);
    await expect(browse.projectPath).toHaveText('/home/user/nowhere');
    await expect(browse.root).toContainText('lists no sessions for this path');
    // The rail has no project here to offer a New session, so the pane does.
    await expect(browse.newSessionButton).toBeVisible();
    await expect(browse.newSessionButton).toHaveCSS('text-decoration-line', 'none');
    expect(agent.log.count('session/new')).toBe(0);
    await browse.newSessionButton.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await settled(page, agent);
    expect(agent.log.count('session/new')).toBe(1);
  });

  test('a disabled connection shows its banner, and Enable connects it', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v2', enabled: false }] });
    await page.goto('/c/c-e2e-1');
    const browse = new BrowsePage(page);
    await expect(browse.banner).toContainText('Connection disabled');
    expect(agent.log.count('initialize')).toBe(0);
    const mark = agent.log.mark();
    await browse.enableButton.click();
    await expect(browse.banner).toHaveCount(0);
    await expect(browse.directoryRows).toHaveCount(3);
    await settled(page, agent);
    expect(agent.log.count('initialize', mark)).toBe(1);
  });

  test('an idle connection offers Connect, which connects without expanding the rail', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, {
      connections: [{ profile: 'v2', expanded: true }],
      prefs: { autoConnect: false },
    });
    await page.goto('/c/c-e2e-1');
    const browse = new BrowsePage(page);
    // The persisted expansion was restored without connecting: the banner
    // is the only sign the connection is not up yet.
    await expect(browse.banner).toContainText('Not connected');
    expect(agent.log.count('initialize')).toBe(0);
    await browse.connectButton.click();
    await expect(browse.banner).toHaveCount(0);
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.log.count('initialize')).toBe(1);
  });

  test('a connect failure shows the error banner, and Reconnect recovers', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    agent.faults.refuseConnections(true);
    await page.goto('/c/c-e2e-1');
    const browse = new BrowsePage(page);
    await expect(browse.banner).toHaveClass(/error/);
    await expect(browse.banner).toContainText(/connect/i);
    await expect(browse.reconnectButton).toBeVisible();
    // The server comes back: the retry succeeds.
    agent.faults.refuseConnections(false);
    await browse.reconnectButton.click();
    await expect(browse.banner).toHaveCount(0);
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
  });

  test('a reconnect that fails on authentication asks for it by name', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/c/c-e2e-1');
    const browse = new BrowsePage(page);
    // Connected: no banner at all.
    await expect(browse.banner).toHaveCount(0);
    // The socket drops, and the automatic reconnect is told to authenticate.
    agent.faults.error('initialize', {
      code: -32001,
      message: 'authentication required: log in again',
    });
    agent.faults.dropSockets('now');
    await expect(browse.banner).toContainText('Authentication required — see Settings');
    // The banner's way out is the connections section of Settings.
    await expect(browse.banner.getByRole('link', { name: 'Open' })).toHaveAttribute(
      'href',
      '/settings',
    );
    // The demand is terminal: the connect attempt the cycle made — a
    // v2-shaped initialize, then the v1-shaped fallback — is the last;
    // nothing reconnects behind the banner.
    expect(agent.log.count('initialize')).toBe(3);
    await settled(page, agent);
  });

  test('a deep link to an unknown connection shows the error pane', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/c/no-such-connection');
    const browse = new BrowsePage(page);
    await expect(browse.root).toContainText('Connection not found');
    await expect(browse.root).toContainText('may have been removed');
    await expect(browse.root.getByRole('link', { name: 'Connections' })).toBeVisible();
    await settled(page, agent);
  });
});
