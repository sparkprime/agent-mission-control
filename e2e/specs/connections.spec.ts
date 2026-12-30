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
    await page.goto('/settings');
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
    await page.goto('/settings');
    const card = connections.card('fake-v2');
    await expect(card.statusBadge).toHaveText(/ready/);
    const mark = agent.log.mark();
    await card.testButton.click();
    await expect(card.testingRow).toBeVisible();
    // The matrix: protocol version, agent, capabilities.
    await expect(card.protocolBadge).toHaveText('protocol v2');
    await expect(card.root).toContainText('opencode');
    await expect(card.matrixRow('session/list')).toContainText('yes');
    await expect(card.matrixRow('session/set_title')).toContainText('yes');
    await expect(card.matrixRow('image prompts')).toContainText('yes');
    // The advertised authentication methods sit at the bottom of the result,
    // labelled as what they are, one row per method: the spec allows several,
    // and the fake advertises an agent method and a terminal one. They are
    // not in the summary row next to the version.
    await expect(card.summary).not.toContainText('Mock');
    const auth = card.authMethods;
    await expect(auth).toContainText('Advertised authentication methods');
    await expect(auth).toContainText('Mock login');
    await expect(auth).toContainText('Mock terminal login');
    await expect(auth).toContainText('agent');
    await expect(auth).toContainText('terminal');
    // The terminal method's args are the command to run on the agent's host.
    await expect(auth).toContainText('auth login');
    // A runtime that is up is never disturbed by a Test: the badge never
    // left ready, and the probe's initialize is the only one — a reconnect
    // would show as a second one.
    await expect(card.statusBadge).toHaveText(/ready/);
    expect(agent.log.count('initialize', mark)).toBe(1);
    await settled(page, agent);
    // The test connection's socket closes when the test finishes.
    allow.socketClose();
  });

  test('a successful Test reconnects a connection sitting in error', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    // The server is down at load, so the auto-connect lands the connection
    // in error — the state whose remedy a Test is.
    agent.faults.refuseConnections(true);
    await page.goto('/settings');
    const connections = new ConnectionsPage(page);
    const card = connections.card('fake-v2');
    await expect(card.statusBadge).toHaveText(/error/);
    // The server is back, and a Test that reaches it proved everything a
    // connect needs, so the runtime reconnects on it without a separate
    // press of Reconnect.
    agent.faults.refuseConnections(false);
    const mark = agent.log.mark();
    await card.testButton.click();
    await expect(card.protocolBadge).toHaveText('protocol v2');
    await expect(card.statusBadge).toHaveText(/ready/);
    await settled(page, agent);
    // The probe's initialize and the reconnect's: the runtime itself
    // re-connected, not just the probe.
    expect(agent.log.count('initialize', mark)).toBe(2);
    // The test connection's socket closes when the test finishes.
    allow.socketClose();
  });

  test('a successful Test reconnects a connection parked at auth-required', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/settings');
    const connections = new ConnectionsPage(page);
    const card = connections.card('fake-v2');
    await expect(card.statusBadge).toHaveText(/ready/);
    // The socket drops and the cycle's attempt is told to authenticate: a
    // terminal state only the user's next move can end. Two once-faults,
    // because a failed negotiation retries the request v1-shaped — both
    // attempts must fail, and both faults are spent on them, leaving none
    // for the probe.
    agent.faults.error(
      'initialize',
      { code: -32001, message: 'authentication required: log in again' },
      { once: true },
    );
    agent.faults.error(
      'initialize',
      { code: -32001, message: 'authentication required: log in again' },
      { once: true },
    );
    agent.faults.dropSockets('now');
    await expect(card.statusBadge).toHaveText(/auth required/);
    // The fault was spent on the cycle's attempt, so the probe succeeds and
    // the runtime retries with the credentials that now work.
    const mark = agent.log.mark();
    await card.testButton.click();
    await expect(card.protocolBadge).toHaveText('protocol v2');
    await expect(card.statusBadge).toHaveText(/ready/);
    await settled(page, agent);
    // The probe's initialize and the reconnect's.
    expect(agent.log.count('initialize', mark)).toBe(2);
    // The test connection's socket closes when the test finishes.
    allow.socketClose();
  });

  test('a successful Test during a reconnect cycle recovers the connection', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/settings');
    const connections = new ConnectionsPage(page);
    const card = connections.card('fake-v2');
    await expect(card.statusBadge).toHaveText(/ready/);
    // The socket drops into a cycle whose attempts the server refuses: the
    // badge sits at reconnecting on a pending backoff wait.
    agent.faults.refuseConnections(true);
    agent.faults.dropSockets('now');
    await expect(card.statusBadge).toHaveText(/reconnecting/);
    // The server returns; the probe succeeds and the runtime reconnects on
    // it at once, skipping the cycle's remaining wait.
    agent.faults.refuseConnections(false);
    await card.testButton.click();
    await expect(card.statusBadge).toHaveText(/ready/);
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
    await page.goto('/settings');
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
    await expect(hints).toContainText('npm install -g @agentclientprotocol/codex-acp');
    await expect(hints).toContainText('websocketd --port 4099 codex-acp');
    await expect(hints).toContainText('ws://localhost:4099');
    // The single-user-machine caveat travels with the recipes.
    await expect(hints).toContainText('single-user machine');
    // The recipes are the standard backend's: the ticket backend hides them.
    await connections.dialog.backendSelect.selectOption('ticket');
    await expect(hints).toBeHidden();
    await connections.dialog.backendSelect.selectOption('standard');
    await expect(hints).toBeVisible();
  });

  test('the recipes follow the backend in the edit dialog too', async ({ page, agent }) => {
    await seed(page, agent);
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
    await connections.card('fake-v2').editButton.click();
    await expect(connections.dialog.root).toContainText('Edit ACP Connection');
    // Add and edit show the same panel: the recipes are there for the standard
    // backend — a connection being switched to it may want them.
    await expect(connections.dialog.setupHints).toBeVisible();
    await connections.dialog.backendSelect.selectOption('ticket');
    await expect(connections.dialog.setupHints).toBeHidden();
  });

  test('a plain ws:// URL to a non-loopback host warns in the dialog', async ({ page }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
    await connections.addButton.click();
    await connections.dialog.urlField.fill('ws://example.com:8765');
    await expect(connections.dialog.insecureWarning).toContainText('non-loopback');
    // localhost is exempt.
    await connections.dialog.urlField.fill('ws://localhost:8765');
    await expect(connections.dialog.insecureWarning).toBeHidden();
  });

  test('a malformed URL cannot be saved', async ({ page }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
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
    // The load-time failure opened the row on its own: the pane is where the
    // failure is stated, and a fresh tab starts collapsed.
    await expect(conn.section).toHaveAttribute('aria-expanded', 'true');
    await expect(conn.errorPane).toContainText(
      'the server is unreachable, or the browser refused the connection',
    );
    await expect(conn.reconnectButton).toBeVisible();
    agent.faults.refuseConnections(false);
    await conn.reconnectButton.click();
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    // A successful Reconnect fetches the list (the error dropped it), so the
    // agent's projects appear; the folder rows start collapsed, so open them.
    await conn.expand();
    await expect(conn.project('agent-mission-control').node).toBeVisible();
    await settled(page, agent);
  });

  test('a healthy load-time auto-connect leaves the row collapsed', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    // Connected at load, and the row the seed left collapsed stays that way:
    // opening a row on a failure never grows into opening them always.
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await expect(conn.section).toHaveAttribute('aria-expanded', 'false');
    await settled(page, agent);
  });

  test('a plain wss socket that never opened states the certificate and offers the trust link', async ({
    page,
    agent,
  }) => {
    // A standard backend on a wss:// URL against the plain-http fake: the
    // TLS handshake fails, which a browser shows exactly like an unreachable
    // server or a certificate it has not accepted — so the pane names the
    // certificate and offers the server's own page, the same remedy the
    // ticketed exchange offers (see ticket.spec.ts).
    await seed(page, agent, {
      connections: [{ profile: 'v2', url: agent.url('v2').replace('ws://', 'wss://') }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    // The load-time failure opened the row on its own: the pane shows without
    // a click.
    await expect(conn.section).toHaveAttribute('aria-expanded', 'true');
    await expect(conn.errorPane).toContainText(
      'the server is unreachable, or its certificate is not trusted in this browser yet',
    );
    // The link opens the server's own page: same host, port and path, https.
    await expect(conn.trustLink).toHaveAttribute(
      'href',
      agent.url('v2').replace('ws://', 'https://'),
    );
    await settled(page, agent);
    // The socket never opened, so nothing reached the agent.
    expect(agent.log.count('initialize')).toBe(0);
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

  test('a reconnect that keeps failing stays reconnecting through its attempts', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    // The server starts refusing upgrades, so every attempt of the cycle
    // fails; the row must read one state — reconnecting — the whole time,
    // never flipping to an error between attempts.
    agent.faults.refuseConnections(true);
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    // Sample across two failed attempts (the backoff is 1 s then 2 s,
    // jittered ±25%): the title must read reconnecting throughout.
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
      await page.waitForTimeout(250);
    }
    // The server returns and the cycle recovers by itself: attempts were
    // running the whole time, and no press was needed. The generous
    // timeout covers the next backoff window (up to 8 s).
    agent.faults.refuseConnections(false);
    await expect(conn.row).toHaveAttribute('title', /Connected/, { timeout: 30_000 });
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
    await page.goto('/settings');
    const card = connections.card('dead-endpoint');
    // The load-time auto-connect failed: the badge states the error the
    // Test is about to agree with.
    await expect(card.statusBadge).toHaveText(/error/);
    await card.testButton.click();
    await expect(card.matrixError).toContainText(
      'the server is unreachable, or the browser refused the connection',
    );
    // A failed Test changes nothing: the connection keeps its error state.
    await expect(card.statusBadge).toHaveText(/error/);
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
    await page.goto('/settings');
    await expect(connections.card('primary').statusBadge).toHaveText(/ready/);
    await expect(connections.card('legacy').statusBadge).toHaveText(/ready/);
    await settled(page, agent);
  });

  test('the backend select reveals the ticket section; the trust link is a wss thing', async ({
    page,
  }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
    await connections.addButton.click();
    // Simple is the default and shows no credentials.
    await expect(connections.dialog.backendSelect).toHaveValue('standard');
    await expect(connections.dialog.backendHint).toHaveText(
      'Simple covers every plain ACP WebSocket endpoint.',
    );
    await expect(connections.dialog.usernameField).toBeHidden();
    await expect(connections.dialog.passwordField).toBeHidden();
    await connections.dialog.backendSelect.selectOption('ticket');
    // The Authentication select decides what the ticket section shows;
    // None (the default) keeps it empty.
    await expect(connections.dialog.authSelect).toBeVisible();
    await expect(connections.dialog.authSelect).toHaveValue('none');
    await expect(connections.dialog.usernameField).toBeHidden();
    await expect(connections.dialog.passwordField).toBeHidden();
    await connections.dialog.authSelect.selectOption('basic');
    await expect(connections.dialog.usernameField).toBeVisible();
    await expect(connections.dialog.passwordField).toBeVisible();
    // The hint states the selected backend only.
    await expect(connections.dialog.backendHint).toHaveText(
      "The server accepts the given credential on a special-purpose HTTP endpoint, returning a one-time ticket. This is provided via a WebSocket 'subprotocol'. ACP does not define this exchange; the endpoint and subprotocol are set under Advanced, and start out as acp-demux's.",
    );
    // The trust link: not for a plain ws:// URL...
    await connections.dialog.urlField.fill('ws://127.0.0.1:4097/acp');
    await expect(connections.dialog.trustLink).toBeHidden();
    // ...and for a wss:// one it opens the server's own page.
    await connections.dialog.urlField.fill('wss://127.0.0.1:4097/acp');
    await expect(connections.dialog.trustLink).toHaveAttribute(
      'href',
      'https://127.0.0.1:4097/acp',
    );
    // The shared key trades the pair for one field.
    await connections.dialog.authSelect.selectOption('shared-key');
    await expect(connections.dialog.usernameField).toBeHidden();
    await expect(connections.dialog.passwordField).toBeHidden();
    await expect(connections.dialog.keyField).toBeVisible();
    await expect(connections.dialog.rememberKeyCheckbox).toBeVisible();
    // The token endpoint replaces the typed secret with the URL and the
    // collapsed Advanced section.
    await connections.dialog.authSelect.selectOption('token-endpoint');
    await expect(connections.dialog.usernameField).toBeHidden();
    await expect(connections.dialog.passwordField).toBeHidden();
    await expect(connections.dialog.tokenUrlField).toBeVisible();
    await expect(connections.dialog.advanced).toBeVisible();
    await expect(connections.dialog.trustLink).toBeVisible();
    // Switching back to Standard hides the section again.
    await connections.dialog.backendSelect.selectOption('standard');
    await expect(connections.dialog.authSelect).toBeHidden();
    await expect(connections.dialog.passwordField).toBeHidden();
    await expect(connections.dialog.tokenUrlField).toBeHidden();
    await expect(connections.dialog.trustLink).toBeHidden();
    await expect(connections.dialog.backendHint).toHaveText(
      'Simple covers every plain ACP WebSocket endpoint.',
    );
  });

  test('the token-endpoint auth saves its config, and Save waits for a valid token URL', async ({
    page,
  }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
    await connections.addButton.click();
    await connections.dialog.fill('corp agent', 'ws://127.0.0.1:4097/acp');
    await connections.dialog.backendSelect.selectOption('ticket');
    await connections.dialog.authSelect.selectOption('token-endpoint');
    // Save waits for a usable token URL; the hint says what is wrong.
    await connections.dialog.tokenUrlField.fill('sso.corp.example/token');
    await expect(connections.dialog.tokenUrlErrorHint).toHaveText(
      'Must be an http:// or https:// URL.',
    );
    await expect(connections.dialog.save).toBeDisabled();
    await connections.dialog.tokenUrlField.fill('https://sso.corp.example/token');
    await expect(connections.dialog.tokenUrlErrorHint).toBeHidden();
    await expect(connections.dialog.save).toBeEnabled();
    // The collapsed Advanced section carries the non-standard paths.
    await connections.dialog.openAdvanced();
    await connections.dialog.tokenPathField.fill('data.accessToken');
    await connections.dialog.lifetimePathField.fill('data.ttl');
    await connections.dialog.fallbackMinutesField.fill('90');
    // A headers line that is not a Name: value pair blocks Save; pairs
    // persist and prefill.
    await connections.dialog.tokenHeadersField.fill('Content-Type');
    await expect(connections.dialog.tokenHeadersErrorHint).toHaveText(
      'One Name: value pair per line; this is not one: Content-Type',
    );
    await expect(connections.dialog.save).toBeDisabled();
    await connections.dialog.tokenHeadersField.fill(
      'Content-Type: application/x-www-form-urlencoded\nX-Corp-Header: sso-1',
    );
    await expect(connections.dialog.save).toBeEnabled();
    await connections.dialog.save.click();
    await expect(connections.dialog.root).toBeHidden();

    const stored = async (): Promise<{
      connections: Array<{
        id: string;
        name: string;
        auth?: string;
        tokenUrl?: string;
        tokenPath?: string;
        expiresInPath?: string;
        tokenHeaders?: string;
        fallbackMinutes?: number;
        username?: string;
        key?: string;
      }>;
    }> => page.evaluate(() => JSON.parse(localStorage.getItem('agent-mission-control:v1') ?? '{}'));
    const saved = (await stored()).connections.find((c) => c.name === 'corp agent');
    expect(saved?.auth).toBe('token-endpoint');
    expect(saved?.tokenUrl).toBe('https://sso.corp.example/token');
    expect(saved?.tokenPath).toBe('data.accessToken');
    expect(saved?.expiresInPath).toBe('data.ttl');
    expect(saved?.tokenHeaders).toBe(
      'Content-Type: application/x-www-form-urlencoded\nX-Corp-Header: sso-1',
    );
    expect(saved?.fallbackMinutes).toBe(90);
    // The other auth's fields carry nothing.
    expect(saved?.username).toBe('');
    expect(saved?.key).toBe('');

    // The edit dialog prefills what was saved.
    await connections.card('corp agent').editButton.click();
    await expect(connections.dialog.authSelect).toHaveValue('token-endpoint');
    await expect(connections.dialog.tokenUrlField).toHaveValue('https://sso.corp.example/token');
    await expect(connections.dialog.tokenPathField).toHaveValue('data.accessToken');
    await expect(connections.dialog.lifetimePathField).toHaveValue('data.ttl');
    await expect(connections.dialog.tokenHeadersField).toHaveValue(
      'Content-Type: application/x-www-form-urlencoded\nX-Corp-Header: sso-1',
    );
    await expect(connections.dialog.fallbackMinutesField).toHaveValue('90');
  });

  test('a ticket connection saves, and the password lives where the consent puts it', async ({
    page,
  }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
    await connections.addButton.click();
    await connections.dialog.fill('keyed agent', 'ws://127.0.0.1:4097/acp');
    await connections.dialog.backendSelect.selectOption('ticket');
    await connections.dialog.authSelect.selectOption('basic');
    await connections.dialog.usernameField.fill('ada');
    await connections.dialog.passwordField.fill('sekret');
    // Without the consent the password stays out of the shared document: this
    // tab keeps it in its session store.
    await connections.dialog.rememberPasswordCheckbox.uncheck();
    await connections.dialog.save.click();
    await expect(connections.dialog.root).toBeHidden();

    const stored = async (): Promise<{
      connections: Array<{
        id: string;
        name: string;
        backend?: string;
        auth?: string;
        username?: string;
        key?: string;
      }>;
    }> => page.evaluate(() => JSON.parse(localStorage.getItem('agent-mission-control:v1') ?? '{}'));
    const sessionKeys = async (): Promise<Record<string, string>> =>
      page.evaluate(() =>
        JSON.parse(sessionStorage.getItem('agent-mission-control:keys:v1') ?? '{}'),
      );

    const saved = (await stored()).connections.find((c) => c.name === 'keyed agent');
    expect(saved?.backend).toBe('ticket');
    expect(saved?.auth).toBe('basic');
    expect(saved?.username).toBe('ada');
    expect(saved?.key).toBe('');
    expect(await sessionKeys()).toMatchObject({ [saved!.id]: 'sekret' });

    // The edit dialog prefills what this tab knows, and the checkbox reflects
    // where the password lives.
    await connections.card('keyed agent').editButton.click();
    await expect(connections.dialog.backendSelect).toHaveValue('ticket');
    await expect(connections.dialog.usernameField).toHaveValue('ada');
    await expect(connections.dialog.passwordField).toHaveValue('sekret');
    await expect(connections.dialog.rememberPasswordCheckbox).not.toBeChecked();

    // With the consent the password moves into the shared document and leaves
    // the session store.
    await connections.dialog.rememberPasswordCheckbox.check();
    await connections.dialog.save.click();
    await expect(connections.dialog.root).toBeHidden();
    const remembered = (await stored()).connections.find((c) => c.name === 'keyed agent');
    expect(remembered?.key).toBe('sekret');
    expect(await sessionKeys()).toEqual({});
  });

  test('the password and key fields show their text on request, and start hidden every time', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret' }],
    });
    const connections = new ConnectionsPage(page);
    const { dialog } = connections;
    await page.goto('/settings');
    await connections.card('fake-v2').editButton.click();
    // The seeded key is a Basic password: hidden, and the eye shows it.
    await expect(dialog.passwordField).toHaveAttribute('type', 'password');
    await expect(dialog.revealButton).toHaveAccessibleName('Show password');
    await dialog.revealButton.click();
    await expect(dialog.passwordField).toHaveAttribute('type', 'text');
    await expect(dialog.passwordField).toHaveValue('sekret');
    await expect(dialog.revealButton).toHaveAccessibleName('Hide password');
    await dialog.revealButton.click();
    await expect(dialog.passwordField).toHaveAttribute('type', 'password');

    // Revealed, then another credential: that secret starts hidden.
    await dialog.revealButton.click();
    await dialog.authSelect.selectOption('shared-key');
    await expect(dialog.keyField).toHaveAttribute('type', 'password');
    await expect(dialog.revealButton).toHaveAccessibleName('Show key');
    await dialog.keyField.fill('tok-123');
    await dialog.revealButton.click();
    await expect(dialog.keyField).toHaveAttribute('type', 'text');
    await expect(dialog.keyField).toHaveValue('tok-123');

    // Typing in the revealed field edits the same value, and a new opening starts hidden.
    await dialog.cancel.click();
    await connections.card('fake-v2').editButton.click();
    await expect(dialog.passwordField).toHaveAttribute('type', 'password');
  });

  test('a shared-key connection saves, and the key lives where the consent puts it', async ({
    page,
  }) => {
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
    await connections.addButton.click();
    await connections.dialog.fill('bearer agent', 'ws://127.0.0.1:4097/acp');
    await connections.dialog.backendSelect.selectOption('ticket');
    await connections.dialog.authSelect.selectOption('shared-key');
    await connections.dialog.keyField.fill('tok-123');
    // Without the consent the key stays out of the shared document: this
    // tab keeps it in its session store.
    await connections.dialog.rememberKeyCheckbox.uncheck();
    await connections.dialog.save.click();
    await expect(connections.dialog.root).toBeHidden();

    const stored = async (): Promise<{
      connections: Array<{
        id: string;
        name: string;
        auth?: string;
        username?: string;
        key?: string;
      }>;
    }> => page.evaluate(() => JSON.parse(localStorage.getItem('agent-mission-control:v1') ?? '{}'));
    const sessionKeys = async (): Promise<Record<string, string>> =>
      page.evaluate(() =>
        JSON.parse(sessionStorage.getItem('agent-mission-control:keys:v1') ?? '{}'),
      );

    const saved = (await stored()).connections.find((c) => c.name === 'bearer agent');
    expect(saved?.auth).toBe('shared-key');
    expect(saved?.username).toBe('');
    expect(saved?.key).toBe('');
    expect(await sessionKeys()).toMatchObject({ [saved!.id]: 'tok-123' });

    // The edit dialog prefills what this tab knows, and the checkbox reflects
    // where the key lives.
    await connections.card('bearer agent').editButton.click();
    await expect(connections.dialog.authSelect).toHaveValue('shared-key');
    await expect(connections.dialog.keyField).toHaveValue('tok-123');
    await expect(connections.dialog.rememberKeyCheckbox).not.toBeChecked();

    // With the consent the key moves into the shared document and leaves the
    // session store.
    await connections.dialog.rememberKeyCheckbox.check();
    await connections.dialog.save.click();
    await expect(connections.dialog.root).toBeHidden();
    const remembered = (await stored()).connections.find((c) => c.name === 'bearer agent');
    expect(remembered?.key).toBe('tok-123');
    expect(await sessionKeys()).toEqual({});
  });

  test('a rename shows in the rail and on the card without a navigation', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
    await connections.card('fake-v2').editButton.click();
    await connections.dialog.nameField.fill('renamed agent');
    await connections.dialog.save.click();
    await expect(connections.dialog.root).toBeHidden();
    // The card list and the rail read the config signal, so both show the
    // new name the moment it is saved; nothing navigates to re-render them.
    await expect(connections.card('renamed agent').statusBadge).toHaveText(/ready/);
    await expect(connections.card('fake-v2').root).toHaveCount(0);
    const rail = new Rail(page);
    await expect(rail.connection('renamed agent').statusText).toContainText('renamed agent');
    await expect(rail.connection('fake-v2').row).toHaveCount(0);
    await settled(page, agent);
  });

  test("the rail's Edit… opens that connection's edit dialog", async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    // The row's actions appear on hover: the row must be hovered for the
    // actions button to take pointer events.
    await conn.row.hover();
    await conn.actionsButton.click();
    await menu(page).item('Edit…').click();
    const connections = new ConnectionsPage(page);
    await expect(connections.dialog.root).toContainText('Edit ACP Connection');
    // The dialog is the named connection's, and the fragment is consumed:
    // the URL says /settings, and a reload does not reopen the dialog.
    await expect(connections.dialog.nameField).toHaveValue('fake-v2');
    await expect(page).toHaveURL(/\/settings$/);
    await connections.dialog.cancel.click();
    await expect(connections.dialog.root).toBeHidden();
    await settled(page, agent);
  });
});
