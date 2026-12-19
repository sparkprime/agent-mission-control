import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { ConnectionsPage } from '../pages/connections';

/**
 * The ticket exchange's names are the connection's to configure: the endpoint,
 * the JSON path of the ticket in its answer, and the subprotocol prefix.
 * A server that speaks the exchange under other names connects when the
 * connection names them, and a mismatch is stated rather than guessed at. The
 * defaults are acp-demux's (`ticket.spec.ts` covers them), the dialog keeps
 * the names in its Advanced section, prefilled and editable, and a stored
 * connection from before the names were fields keeps connecting.
 */
test.describe('ticket exchange names', () => {
  test('a server under other names connects when the connection names them', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    agent.tickets.rename({
      endpoint: 'auth/ws-ticket',
      field: 'data.ticketId',
      subprotocol: 'x-ticket.',
    });
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          key: 'sekret',
          // A leading slash or none: the path is appended either way.
          ticketEndpoint: '/auth/ws-ticket',
          ticketJsonPath: 'data.ticketId',
          ticketSubprotocol: 'x-ticket.',
        },
      ],
    });
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(1);
    expect(agent.tickets.redeemed()).toBe(1);
  });

  test('an endpoint that is a whole http(s) address is used as it stands', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    agent.tickets.rename({ endpoint: 'mint' });
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          key: 'sekret',
          ticketEndpoint: `${agent.origin()}/v2/mint`,
        },
      ],
    });
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tickets.redeemed()).toBe(1);
  });

  test('an empty prefix offers the bare ticket, and an empty endpoint posts to the connection path', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    agent.tickets.rename({ endpoint: '', subprotocol: '' });
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          key: 'sekret',
          ticketEndpoint: '',
          ticketSubprotocol: '',
        },
      ],
    });
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(1);
    expect(agent.tickets.redeemed()).toBe(1);
  });

  test('a ticket the connection looks for elsewhere in the answer is stated', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    agent.tickets.rename({ field: 'data.ticketId' });
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret' }],
    });
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText("expected JSON with a string at 'ticket'");
    await expect(conn.errorPane).toContainText('ticket settings under Advanced');
    await settled(page, agent);
    expect(agent.tickets.redeemed()).toBe(0);
  });

  test('a subprotocol prefix the server does not take is a failed handshake', async ({
    page,
    agent,
    allow,
  }) => {
    agent.tickets.require('sekret');
    agent.tickets.rename({ subprotocol: 'x-ticket.' });
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret' }],
    });
    // The browser closing the handshake it could not complete.
    allow.socketClose();
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText('did not complete the ticketed WebSocket handshake');
    await expect(conn.errorPane).toContainText('subprotocol prefix');
    await settled(page, agent);
    expect(agent.tickets.issued()).toBeGreaterThan(0);
    expect(agent.tickets.redeemed()).toBe(0);
  });

  test('an endpoint the server does not serve is stated with the endpoint in the hint', async ({
    page,
    agent,
    allow,
  }) => {
    agent.tickets.require('sekret');
    allow.consoleError(/has been blocked by CORS policy/);
    await seed(page, agent, {
      connections: [
        { profile: 'v2', backend: 'ticket', key: 'sekret', ticketEndpoint: 'no-such-endpoint' },
      ],
    });
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText('/v2/no-such-endpoint');
    await expect(conn.errorPane).toContainText('check the backend type and the ticket endpoint');
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(0);
  });

  test('the dialog prefills the names in Advanced, behind a credential, and saves edits', async ({
    page,
  }) => {
    const connections = new ConnectionsPage(page);
    const { dialog } = connections;
    await page.goto('/settings');
    await connections.addButton.click();
    await dialog.fill('corp agent', 'ws://127.0.0.1:4097/acp');
    // Simple backend, or no credential: no exchange, nothing to name.
    await expect(dialog.advanced).toBeHidden();
    await dialog.backendSelect.selectOption('ticket');
    await expect(dialog.advanced).toBeHidden();
    await dialog.authSelect.selectOption('shared-key');
    await dialog.keyField.fill('tok-123');
    await dialog.openAdvanced();
    // acp-demux's names are the values in the fields, not placeholders.
    await expect(dialog.ticketEndpointField).toHaveValue('/ticket');
    await expect(dialog.ticketJsonPathField).toHaveValue('ticket');
    await expect(dialog.subprotocolField).toHaveValue('acp-ticket.');
    // The token paths belong to the token endpoint alone.
    await expect(dialog.tokenPathField).toBeHidden();

    // A name the transport cannot use blocks Save and says why.
    await dialog.ticketEndpointField.fill('ftp://corp.example/ticket');
    await expect(dialog.save).toBeDisabled();
    await expect(dialog.root).toContainText(
      'Must be a path, or a whole http:// or https:// address.',
    );
    await dialog.ticketEndpointField.fill('/auth/ws-ticket');
    await dialog.subprotocolField.fill('not valid');
    await expect(dialog.save).toBeDisabled();
    await expect(dialog.root).toContainText(
      'Letters, digits and the symbols of an HTTP token only.',
    );
    await dialog.subprotocolField.fill('x-ticket.');
    await dialog.ticketJsonPathField.fill('');
    await expect(dialog.save).toBeDisabled();
    await expect(dialog.root).toContainText('Required.');
    await dialog.ticketJsonPathField.fill('data.ticketId');
    await expect(dialog.save).toBeEnabled();
    await dialog.save.click();
    await expect(dialog.root).toBeHidden();

    const stored = async (): Promise<
      Array<{
        name: string;
        ticketEndpoint?: string;
        ticketJsonPath?: string;
        ticketSubprotocol?: string;
      }>
    > =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('agent-mission-control:v1') ?? '{}').connections,
      );
    expect((await stored()).find((c) => c.name === 'corp agent')).toMatchObject({
      ticketEndpoint: '/auth/ws-ticket',
      ticketJsonPath: 'data.ticketId',
      ticketSubprotocol: 'x-ticket.',
    });

    // Edit shows them back; the token endpoint adds its own paths to the same section.
    await connections.card('corp agent').editButton.click();
    await dialog.openAdvanced();
    await expect(dialog.ticketEndpointField).toHaveValue('/auth/ws-ticket');
    await expect(dialog.ticketJsonPathField).toHaveValue('data.ticketId');
    await expect(dialog.subprotocolField).toHaveValue('x-ticket.');
    await dialog.authSelect.selectOption('token-endpoint');
    await expect(dialog.advanced).toHaveCount(1);
    await expect(dialog.tokenPathField).toBeVisible();
    await expect(dialog.ticketEndpointField).toHaveValue('/auth/ws-ticket');

    // Emptying the endpoint and the prefix is allowed: they are values too.
    await dialog.authSelect.selectOption('shared-key');
    await dialog.ticketEndpointField.fill('');
    await dialog.subprotocolField.fill('');
    await expect(dialog.save).toBeEnabled();
    await dialog.save.click();
    await expect(dialog.root).toBeHidden();
    expect((await stored()).find((c) => c.name === 'corp agent')).toMatchObject({
      ticketEndpoint: '',
      ticketJsonPath: 'data.ticketId',
      ticketSubprotocol: '',
    });
  });

  test('editing only the names reaches the connection: the dialog shows them and the next connect uses them', async ({
    page,
    agent,
    allow,
  }) => {
    agent.tickets.require('sekret');
    agent.tickets.rename({ subprotocol: 'x-ticket.' });
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret' }],
    });
    // The default prefix is not the server's: the connect fails the handshake.
    allow.socketClose();
    const connections = new ConnectionsPage(page);
    const { dialog } = connections;
    await page.goto('/settings');
    await expect(connections.card('fake-v2').statusBadge).toHaveText(/error/);

    // Nothing but the prefix changes, which is the whole edit.
    await connections.card('fake-v2').editButton.click();
    await dialog.openAdvanced();
    await dialog.subprotocolField.fill('x-ticket.');
    await dialog.save.click();
    await expect(dialog.root).toBeHidden();

    // The next edit shows what was saved, not what the connection started with.
    await connections.card('fake-v2').editButton.click();
    await dialog.openAdvanced();
    await expect(dialog.subprotocolField).toHaveValue('x-ticket.');
    await dialog.cancel.click();

    // And the connection connects with it.
    await connections.card('fake-v2').testButton.click();
    await expect(connections.card('fake-v2').protocolBadge).toBeVisible();
    expect(agent.tickets.redeemed()).toBeGreaterThan(0);
  });

  test('a v9 connection saved while an empty name meant the default gets the defaults', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    const [connection] = await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret' }],
    });
    // A v9 document written when empty fields were the placeholders' defaults.
    await page.addInitScript(
      (payload: { key: string; raw: string }) => {
        try {
          localStorage.setItem(payload.key, payload.raw);
        } catch {
          // ignore
        }
      },
      {
        key: 'agent-mission-control:v1',
        raw: JSON.stringify({
          version: 9,
          connections: [
            {
              id: connection.id,
              name: connection.name,
              url: connection.url,
              enabled: true,
              order: 0,
              backend: 'ticket',
              auth: 'basic',
              username: '',
              key: 'sekret',
              ticketEndpoint: '',
              ticketJsonPath: '',
              ticketSubprotocol: '',
              tokenUrl: '',
              tokenPath: '',
              expiresInPath: '',
              fallbackMinutes: 0,
            },
          ],
        }),
      },
    );
    await page.goto('/settings');
    const connections = new ConnectionsPage(page);
    await expect(connections.card('fake-v2').statusBadge).toHaveText(/ready/);
    expect(agent.tickets.redeemed()).toBe(1);
    await connections.card('fake-v2').editButton.click();
    await connections.dialog.openAdvanced();
    await expect(connections.dialog.ticketEndpointField).toHaveValue('/ticket');
    await expect(connections.dialog.ticketJsonPathField).toHaveValue('ticket');
    await expect(connections.dialog.subprotocolField).toHaveValue('acp-ticket.');
  });

  test('a stored acp-demux connection becomes a ticket connection and keeps connecting', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    const [connection] = await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret' }],
    });
    // The document as a build that named the backend for acp-demux stored it:
    // no names, and the old backend value.
    await page.addInitScript(
      (payload: { key: string; raw: string }) => {
        try {
          localStorage.setItem(payload.key, payload.raw);
        } catch {
          // ignore
        }
      },
      {
        key: 'agent-mission-control:v1',
        raw: JSON.stringify({
          version: 8,
          connections: [
            {
              id: connection.id,
              name: connection.name,
              url: connection.url,
              enabled: true,
              order: 0,
              backend: 'acp-demux',
              auth: 'basic',
              username: '',
              key: 'sekret',
              tokenUrl: '',
              tokenPath: '',
              expiresInPath: '',
              fallbackMinutes: 0,
            },
          ],
        }),
      },
    );
    await page.goto('/settings');
    const connections = new ConnectionsPage(page);
    await expect(connections.card('fake-v2').statusBadge).toHaveText(/ready/);
    await settled(page, agent);
    expect(agent.tickets.redeemed()).toBe(1);
    await connections.card('fake-v2').editButton.click();
    await expect(connections.dialog.backendSelect).toHaveValue('ticket');
    await connections.dialog.openAdvanced();
    await expect(connections.dialog.ticketEndpointField).toHaveValue('/ticket');
    await expect(connections.dialog.ticketJsonPathField).toHaveValue('ticket');
    await expect(connections.dialog.subprotocolField).toHaveValue('acp-ticket.');
  });
});
