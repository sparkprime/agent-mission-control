import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { BrowsePage } from '../pages/browse';
import { SessionPage } from '../pages/session';

/**
 * The browse pane: a rail click that names no session — the
 * connection name, the project label — shows a pane that points back at the
 * rail and creates nothing. It lists no children of the node: sessions and
 * projects are the rail's to show. Sessions are created only by explicit New
 * session actions.
 */
test.describe('the browse pane', () => {
  test('clicking a project label shows its path and points at the rail, creating nothing', async ({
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
    await expect(browse.root).toContainText('Choose a session from the list on the left');
    // The rail lists the sessions; the pane shows none and offers no button.
    await expect(browse.root.locator('a.session-row')).toHaveCount(0);
    await expect(browse.newSessionButton).toHaveCount(0);
    await expect(browse.crumbs).toHaveText('fake-v2›agent-mission-control');
    await settled(page, agent);
    expect(agent.log.count('session/new', mark)).toBe(0);
  });

  test('clicking the connection name shows the agent and address, and no children', async ({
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
    await expect(browse.root).toContainText('Choose a session from the list on the left');
    // The trail carries only the connection's name, as it does one level down.
    await expect(browse.crumbs).toHaveText('fake-v2');
    await expect(browse.root.getByRole('link', { name: 'notes' })).toHaveCount(0);
    await expect(browse.root.locator('a.session-row')).toHaveCount(0);
    await expect(browse.crumbs.locator('.crumb.title')).toHaveCSS('font-weight', '400');
    await settled(page, agent);
    expect(agent.log.count('session/new', mark)).toBe(0);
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
    await expect(browse.root).toContainText('Choose a session from the list on the left');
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
