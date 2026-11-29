import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { ConnectionsPage } from '../pages/connections';
import { Rail } from '../pages/rail';
import { menu } from '../pages/menu';

/**
 * Connections: add via dialog — the only spec that does — the Test
 * button with its capability matrix, enable/disable, row states, the
 * no-list rejection, the insecure-URL warning, and server-down handling.
 */
test.describe('connections', () => {
  test('add a connection via the dialog (the only spec that does)', async ({ page, agent }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/connections');
    await connections.addButton.click();
    await connections.dialog.fill('added agent', agent.url('v2'));
    await connections.dialog.save.click();
    await expect(connections.dialog.root).toBeHidden();
    // The card exists; auto-connect does not apply to connections added
    // after load, so the row starts idle and connects when expanded.
    const card = connections.card('added agent');
    await expect(card.statusBadge).toHaveText(/idle/);
    const rail = new Rail(page);
    const mark = agent.log.mark();
    await rail.connection('added agent').expand();
    await expect(card.statusBadge).toHaveText(/ready/);
    await settled(page, agent);
    // The added connection connected exactly once.
    expect(agent.log.count('initialize', mark)).toBe(1);
  });

  test('Test shows a pending row while in flight, then the capability matrix', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    // The test connection is the profile's second socket; slow its handshake
    // so the pending row is observable.
    agent.faults.delay('initialize', 1200, { socket: 'second' });
    const connections = new ConnectionsPage(page);
    await page.goto('/connections');
    const card = connections.card('fake-v2');
    await card.testButton.click();
    await expect(card.testingRow).toBeVisible();
    // The matrix: protocol version, agent, capabilities.
    await expect(card.protocolBadge).toHaveText('protocol v2');
    await expect(card.root).toContainText('opencode');
    await expect(card.matrixRow('session/list')).toContainText('yes');
    await expect(card.matrixRow('session/set_title')).toContainText('yes');
    await expect(card.matrixRow('image prompts')).toContainText('yes');
    await settled(page, agent);
    // The test connection's socket closes when the test finishes.
    allow.socketClose();
  });

  test('a no-list agent is rejected at connect with the required text', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'no-list' }] });
    allow.socketClose(); // the app closes the socket of a rejected connection
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-no-list');
    await conn.expand();
    await expect(conn.errorPane).toContainText(
      'This agent cannot list sessions, which agent-mission-control requires',
    );
    await expect(conn.reconnectButton).toBeVisible();
  });

  test('disable stops the socket; enable reconnects', async ({ page, agent, allow }) => {
    await seed(page, agent);
    allow.socketClose();
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await conn.actionsButton.click();
    await menu(page).item('Disable').click();
    await expect(conn.row).toHaveAttribute('title', /Connection disabled/);
    await expect(conn.disabledPane).toBeVisible();
    const mark = agent.log.mark();
    await conn.enableButton.click();
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.log.count('initialize', mark)).toBe(1);
  });

  test('a disabled connection never connects', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v2', enabled: false }] });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connection disabled/);
    expect(agent.log.count('initialize')).toBe(0);
    await conn.expand();
    await expect(conn.enableButton).toBeVisible();
    expect(agent.log.count('initialize')).toBe(0);
  });

  test('the add dialog hints at websocketd recipes for real agents', async ({ page }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/connections');
    await connections.addButton.click();
    const hints = connections.dialog.setupHints;
    // The install line covers both package managers.
    await expect(hints).toContainText('apt-get install websocketd');
    await expect(hints).toContainText('brew install websocketd');
    // One recipe per agent, each with its serve command and URL.
    await expect(hints).toContainText('websocketd --port 4097 opencode acp');
    await expect(hints).toContainText('ws://localhost:4097');
    await expect(hints).toContainText('npm install -g claude-agent-acp');
    await expect(hints).toContainText('websocketd --port 4098 claude-agent-acp');
    await expect(hints).toContainText('ws://localhost:4098');
    await expect(hints).toContainText('npm install -g codex-acp');
    await expect(hints).toContainText('websocketd --port 4099 codex-acp');
    await expect(hints).toContainText('ws://localhost:4099');
    // The single-user-machine caveat travels with the recipes.
    await expect(hints).toContainText('single-user machine');
  });

  test('the recipes do not clutter the edit dialog', async ({ page, agent }) => {
    await seed(page, agent);
    const connections = new ConnectionsPage(page);
    await page.goto('/connections');
    await connections.card('fake-v2').editButton.click();
    await expect(connections.dialog.root).toContainText('Edit connection');
    await expect(connections.dialog.setupHints).toBeHidden();
  });

  test('a plain ws:// URL to a non-loopback host warns in the dialog', async ({ page }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/connections');
    await connections.addButton.click();
    await connections.dialog.urlField.fill('ws://example.com:8765');
    await expect(connections.dialog.insecureWarning).toContainText('non-loopback');
    // localhost is exempt.
    await connections.dialog.urlField.fill('ws://localhost:8765');
    await expect(connections.dialog.insecureWarning).toBeHidden();
  });

  test('a malformed URL cannot be saved', async ({ page }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/connections');
    await connections.addButton.click();
    await connections.dialog.urlField.fill('not a url');
    await expect(connections.dialog.urlErrorHint).toContainText('Must be a ws:// or wss:// URL');
    await expect(connections.dialog.save).toBeDisabled();
  });

  test('a server that is down: error state, then a working retry', async ({ page, agent }) => {
    await seed(page, agent);
    agent.faults.refuseConnections(true);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText('Connection lost');
    await expect(conn.reconnectButton).toBeVisible();
    agent.faults.refuseConnections(false);
    await conn.reconnectButton.click();
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
  });

  test('a dropped socket reconnects after backoff', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
  });

  test('Test surfaces a real endpoint error', async ({ page, agent }) => {
    await seed(page, agent, {
      connections: [
        { profile: 'v2' },
        { profile: 'v2', name: 'dead-endpoint', url: 'ws://127.0.0.1:1/none' },
      ],
    });
    const connections = new ConnectionsPage(page);
    await page.goto('/connections');
    const card = connections.card('dead-endpoint');
    await card.testButton.click();
    await expect(card.matrixError).toContainText(/Connection lost/i);
    await settled(page, agent);
  });

  test('the connections page shows every configured connection', async ({ page, agent }) => {
    await seed(page, agent, {
      connections: [
        { profile: 'v2', name: 'primary' },
        { profile: 'v1', name: 'legacy' },
      ],
    });
    const connections = new ConnectionsPage(page);
    await page.goto('/connections');
    await expect(connections.card('primary').statusBadge).toHaveText(/ready/);
    await expect(connections.card('legacy').statusBadge).toHaveText(/ready/);
    await settled(page, agent);
  });
});
