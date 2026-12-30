import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { ConnectionsPage } from '../pages/connections';
import { LandingPage } from '../pages/landing';
import { SessionPage } from '../pages/session';
import { menu } from '../pages/menu';

/**
 * Host grouping: connections sharing a hostname or host alias fold their
 * directories together, sessions keep their owning connection identity,
 * failures stay per-connection, and starting a session offers a chooser when
 * a host has multiple enabled connections.
 */
test.describe('hosts and grouping', () => {
  test('same hostname groups connections by default and keeps identical session ids distinct', async ({
    page,
    agent,
  }) => {
    const cwd = '/work/shared';
    agent.addSessions('v2', [{ cwd, title: 'Codex task', minutesAgo: 1 }]);
    agent.addSessions('v1', [{ cwd, title: 'OpenCode task', minutesAgo: 2 }]);
    await seed(page, agent, {
      connections: [
        { profile: 'v2', name: 'codex', expanded: true },
        { profile: 'v1', name: 'opencode', expanded: true },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    // Both URLs point at 127.0.0.1, so they fold into a single host section.
    await expect(rail.tree.locator('section.conn')).toHaveCount(1);
    const host = rail.connection('127.0.0.1');
    await expect(host.statusText).toHaveText('2 connections');
    await host.expand();
    const shared = host.project('shared');
    await shared.expand();
    await expect(shared.rootRows).toHaveCount(2);
    await expect(shared.rootRows.nth(0)).toContainText('Codex task');
    await expect(shared.rootRows.nth(0).locator('.session-conn')).toHaveText('codex');
    await expect(shared.rootRows.nth(1)).toContainText('OpenCode task');
    await expect(shared.rootRows.nth(1).locator('.session-conn')).toHaveText('opencode');

    // Identical seeded session titles/ids on both connections stay distinct and open on their own connection.
    const amc = host.project('agent-mission-control');
    await amc.expand();
    const fixRows = amc.rootRows.filter({ hasText: 'Fix auth bug' });
    await expect(fixRows).toHaveCount(2);
    const href0 = await fixRows.nth(0).getAttribute('href');
    const href1 = await fixRows.nth(1).getAttribute('href');
    expect(href0).not.toBe(href1);

    await fixRows.nth(1).click();
    const expectedConn = (await fixRows.nth(1).locator('.session-conn').innerText()).trim();
    await expect(new SessionPage(page).composer.textarea).toBeVisible();
    await expect(page.locator('app-session-header .crumb').first()).toHaveText(expectedConn);
    await settled(page, agent);
  });

  test('custom host aliases split connections sharing a hostname and keep paths separate', async ({
    page,
    agent,
  }) => {
    const cwd = '/work/same-path';
    agent.addSessions('v2', [{ cwd, title: 'Alpha work' }]);
    agent.addSessions('v1', [{ cwd, title: 'Beta work' }]);
    await seed(page, agent, {
      connections: [
        { profile: 'v2', name: 'codex', hostAlias: 'box-a', expanded: true },
        { profile: 'v1', name: 'opencode', hostAlias: 'box-b', expanded: true },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.tree.locator('section.conn')).toHaveCount(2);

    const boxA = rail.connection('box-a');
    const boxB = rail.connection('box-b');
    await boxA.expand();
    await boxB.expand();
    await boxA.project('same-path').expand();
    await boxB.project('same-path').expand();

    await expect(boxA.project('same-path').sessionRow('Alpha work')).toBeVisible();
    await expect(boxA.project('same-path').sessionRow('Beta work')).toHaveCount(0);
    await expect(boxB.project('same-path').sessionRow('Beta work')).toBeVisible();
    await expect(boxB.project('same-path').sessionRow('Alpha work')).toHaveCount(0);
    await settled(page, agent);
  });

  test('choosing an agent in a shared folder creates exactly one session on that connection', async ({
    page,
    agent,
  }) => {
    const cwd = '/work/solo';
    agent.addSessions('v2', [{ cwd, title: 'Only on alpha', minutesAgo: 1 }]);
    await seed(page, agent, {
      connections: [
        { profile: 'v2', name: 'alpha', hostAlias: 'devbox', expanded: true },
        { profile: 'v1', name: 'beta', hostAlias: 'devbox', expanded: true },
      ],
    });
    await page.goto('/');
    const host = new Rail(page).connection('devbox');
    await host.expand();
    const project = host.project('solo');
    await expect(project.node).toBeVisible();

    const mark = agent.log.mark();
    await project.node.getByRole('button', { name: 'New session in this project' }).click();
    // Both enabled connections on the host are offered, even though beta has no session in /work/solo yet.
    await expect(menu(page).item('alpha')).toBeVisible();
    await expect(menu(page).item('beta')).toBeVisible();
    await menu(page).item('beta').click();

    await expect(new SessionPage(page).composer.textarea).toBeEnabled();
    expect(agent.log.count('session/new', mark)).toBe(1);
    await expect(page.locator('app-session-header .crumb').first()).toHaveText('beta');
    await settled(page, agent);
  });

  test('Home Start in… deduplicates shared host directories and offers the chooser', async ({
    page,
    agent,
  }) => {
    const cwd = '/work/recent-shared';
    agent.addSessions('v2', [{ cwd, title: 'Alpha recent', minutesAgo: 1 }]);
    agent.addSessions('v1', [{ cwd, title: 'Beta recent', minutesAgo: 2 }]);
    await seed(page, agent, {
      connections: [
        { profile: 'v2', name: 'alpha', hostAlias: 'devbox' },
        { profile: 'v1', name: 'beta', hostAlias: 'devbox' },
      ],
    });
    await page.goto('/');
    const landing = new LandingPage(page);
    const matching = landing.startIn.filter({ hasText: 'recent-shared' });
    await expect(matching).toHaveCount(1);
    await matching.click();
    await expect(menu(page).item('alpha')).toBeVisible();
    await expect(menu(page).item('beta')).toBeVisible();
    await menu(page).item('alpha').click();
    await expect(new SessionPage(page).composer.textarea).toBeEnabled();
    await expect(page.locator('app-session-header .crumb').first()).toHaveText('alpha');
    await settled(page, agent);
  });

  test('an unavailable sibling shows its own error while healthy sessions stay usable', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, {
      connections: [
        { profile: 'v2', name: 'healthy', hostAlias: 'devbox', expanded: true },
        {
          profile: 'v1',
          name: 'broken',
          hostAlias: 'devbox',
          url: 'ws://127.0.0.1:1/dead',
          expanded: true,
        },
      ],
    });
    await page.goto('/');
    const host = new Rail(page).connection('devbox');
    await expect(host.errorPane).toContainText('broken:');
    await expect(host.reconnectButton).toBeVisible();
    await host.expand();
    const project = host.project('agent-mission-control');
    await project.expand();
    await expect(project.sessionRow('Fix auth bug')).toBeVisible();
    await settled(page, agent);
  });

  test('editing a host alias moves the active session row without reconnecting', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent, {
      connections: [{ profile: 'v2', name: 'codex', hostAlias: 'old-host', expanded: true }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const oldHost = rail.connection('old-host');
    await oldHost.expand();
    await oldHost.project('agent-mission-control').expand();
    await oldHost.project('agent-mission-control').sessionRow('Fix auth bug').click();
    await expect(new SessionPage(page).composer.textarea).toBeVisible();
    const sessionUrl = page.url();
    const initMark = agent.log.mark();

    // Edit the connection's host alias via the rail's Edit… menu (client-side navigation keeps the open session alive).
    await oldHost.row.hover();
    await oldHost.actionsButton.click();
    await menu(page).item('Edit…').click();
    const connections = new ConnectionsPage(page);
    await connections.dialog.hostAliasField.fill('new-host');
    await connections.dialog.save.click();
    await expect(connections.dialog.root).toBeHidden();

    // The rail regroups under 'new-host' immediately without opening a new connection.
    await expect(rail.connection('old-host').row).toHaveCount(0);
    await expect(rail.connection('new-host').row).toBeVisible();
    expect(agent.log.count('initialize', initMark)).toBe(0);

    // The original session bookmark stays valid.
    allow.socketClose();
    await page.goto(sessionUrl);
    await expect(new SessionPage(page).composer.textarea).toBeVisible();
    await settled(page, agent);
  });
});
