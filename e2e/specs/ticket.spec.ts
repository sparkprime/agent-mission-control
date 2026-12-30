import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';

/**
 * The ticket backend: a typed credential exchanged for a single-use
 * ticket at the server's `POST <path>/ticket`, presented as the
 * `acp-ticket.*` subprotocol (the defaults; `ticket-names.spec.ts` covers the
 * configurable names) — the Basic password, or the shared key sent
 * whole as the Bearer credential. One ticket per socket (reconnects fetch a
 * fresh one), the failure meanings the dialog and rail state, and the plain
 * socket of a passwordless connection.
 */
test.describe('ticket exchange', () => {
  test('a keyed connection exchanges one ticket per socket', async ({ page, agent }) => {
    agent.tickets.require('sekret');
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', username: 'ada', key: 'sekret' }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(1);
    expect(agent.tickets.redeemed()).toBe(1);

    // A dropped socket reconnects, fetching a fresh ticket: the old one is
    // single-use, and never reused.
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(2);
    expect(agent.tickets.redeemed()).toBe(2);
  });

  test('a v1 negotiation buys a ticket per attempt: two sockets, two tickets', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    await seed(page, agent, {
      connections: [{ profile: 'v1', backend: 'ticket', key: 'sekret' }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection('fake-v1').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    // The v2-shaped attempt is answered v1, so the client retries on a fresh
    // socket: two handshakes, each with its own single-use ticket.
    expect(agent.log.count('initialize')).toBe(2);
    expect(agent.tickets.issued()).toBe(2);
    expect(agent.tickets.redeemed()).toBe(2);
  });

  test('a wrong password is stated as such (401)', async ({ page, agent }) => {
    agent.tickets.require('right-key');
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'wrong-password' }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText('Wrong username or password (401)');
    await settled(page, agent);
    // No ticket was ever issued.
    expect(agent.tickets.issued()).toBe(0);
  });

  test('a wrong password in a reconnect cycle is stated, not retried', async ({ page, agent }) => {
    agent.tickets.require('sekret');
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret', expanded: true }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tickets.attempts()).toBe(1);

    // The server's key changes, then the socket drops: the cycle's attempt
    // presents the old key, and the exchange is refused. A retry would
    // present the same refused key, so the cycle must end at once with the
    // 401 stated — no backoff spent, no "failed repeatedly".
    agent.tickets.require('rotated');
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(conn.errorPane).toContainText('Wrong username or password (401)');
    await expect(conn.reconnectButton).toBeVisible();
    await settled(page, agent);
    // One exchange bought the socket that dropped; one was refused. The
    // refusal ended the cycle, so no further fetch happened behind it.
    expect(agent.tickets.attempts()).toBe(2);
  });

  test('a retry after a dropped list shows no projects until the connect succeeds', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret', expanded: true }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    // The connection is seeded expanded, but its folder rows start collapsed.
    await conn.expand();
    const project = conn.project('agent-mission-control');
    await expect(project.node).toBeVisible();

    // The server's key changes and the socket drops: the cycle's one attempt
    // is refused, so the cycle ends at the 401 — and the connection that
    // filled the list is over, so the list is dropped with it.
    agent.tickets.require('rotated');
    agent.faults.dropSockets('now');
    await expect(conn.errorPane).toContainText('Wrong username or password (401)');
    expect(agent.tickets.attempts()).toBe(2);

    // From here on the rail must never show a project row: the 401 dropped
    // the list, so Reconnect's attempt runs on an empty one. The observer
    // catches the row even between two frames the assertions could miss.
    const armObserver = () =>
      page.evaluate(() => {
        const w = window as { __amcSawProjectRow?: boolean };
        w.__amcSawProjectRow = false;
        new MutationObserver(() => {
          if (document.querySelector('app-rail-project')) w.__amcSawProjectRow = true;
        }).observe(document.body, { childList: true, subtree: true });
      });
    const sawProjectRow = () =>
      page.evaluate(() => (window as { __amcSawProjectRow?: boolean }).__amcSawProjectRow === true);

    await armObserver();
    await conn.reconnectButton.click();
    await expect.poll(() => agent.tickets.attempts()).toBe(3);
    await expect(conn.errorPane).toContainText('Wrong username or password (401)');
    expect(await sawProjectRow()).toBe(false);

    // Reopening the row retries through the expand path; same rule.
    await conn.expandButton.click();
    await expect(conn.errorPane).toBeHidden();
    await armObserver();
    await conn.expandButton.click();
    await expect.poll(() => agent.tickets.attempts()).toBe(4);
    await expect(conn.errorPane).toContainText('Wrong username or password (401)');
    expect(await sawProjectRow()).toBe(false);

    // The key returns and Reconnect succeeds: the success fetches the list
    // again, and the project row is back.
    agent.tickets.require('sekret');
    await conn.reconnectButton.click();
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await expect(project.node).toBeVisible();
    await settled(page, agent);
    expect(agent.tickets.attempts()).toBe(5);
  });

  test('a refused origin is stated with both its meanings (403)', async ({ page, agent }) => {
    agent.tickets.require('sekret');
    agent.tickets.refuseOrigin();
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret' }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText(
      'the server does not admit this page’s origin, or wants a wss:// URL',
    );
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(0);
  });

  test('an unreachable wss server states the certificate and offers the trust link', async ({
    page,
    agent,
  }) => {
    // A wss:// URL against the plain-http fake: the ticket fetch fails at the
    // TLS handshake, which the page sees exactly like an unreachable server
    // or an untrusted certificate.
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          url: agent.url('v2').replace('ws://', 'wss://'),
          backend: 'ticket',
          key: 'sekret',
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText(
      'unreachable, its certificate is not trusted in this browser yet',
    );
    // The link opens the server's own page: same host, port and path, https.
    await expect(conn.trustLink).toHaveAttribute(
      'href',
      agent.url('v2').replace('ws://', 'https://'),
    );
    await settled(page, agent);
  });

  test('a backend without a ticket exchange carries the backend hint in the stated failure', async ({
    page,
    agent,
    allow,
  }) => {
    // No `tickets.require`: the server has no ticket endpoint and answers no
    // CORS preflight, so the fetch fails the way a standard backend fails —
    // indistinguishable from an unreachable server, hence the combined meaning.
    allow.consoleError(/has been blocked by CORS policy/);
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret' }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText(
      'unreachable, its certificate is not trusted in this browser yet, or it did not answer — check the backend type',
    );
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(0);
  });

  test('a ticket the handshake does not echo is a wrong backend', async ({
    page,
    agent,
    allow,
  }) => {
    agent.tickets.require('sekret');
    // Tickets are issued, but the upgrade never echoes the subprotocol — the
    // browser then fails the handshake, exactly as against a standard
    // backend that happens to serve a ticket endpoint.
    agent.tickets.silentUpgrade();
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', key: 'sekret' }],
    });
    // The browser closing the handshake it could not complete.
    allow.socketClose();
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText('did not complete the ticketed WebSocket handshake');
    await settled(page, agent);
    expect(agent.tickets.issued()).toBeGreaterThan(0);
    expect(agent.tickets.redeemed()).toBe(0);
  });

  test('a ticket connection without a password is a plain socket', async ({ page, agent }) => {
    // The server wants no key, and the connection has none: no ticket is
    // fetched, and the socket carries no subprotocol.
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', username: 'ada' }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(0);
  });

  test('a passwordless connection to a server that wants one fails at the handshake', async ({
    page,
    agent,
  }) => {
    agent.tickets.require('sekret');
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket' }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    // A browser cannot put the Basic header on a WebSocket, so there is
    // nothing to present: the handshake is refused, and a socket that never
    // opened says so instead of reading "Connection lost".
    await expect(conn.errorPane).toContainText(
      'the server is unreachable, or the browser refused the connection',
    );
    await expect(conn.reconnectButton).toBeVisible();
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(0);
  });

  test('a shared key buys the ticket as the Bearer credential', async ({ page, agent }) => {
    agent.tickets.bearer('the-shared-key');
    await seed(page, agent, {
      connections: [
        { profile: 'v2', backend: 'ticket', auth: 'shared-key', key: 'the-shared-key' },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tickets.issued()).toBe(1);
    expect(agent.tickets.redeemed()).toBe(1);
  });

  test('a wrong shared key is stated as the rejected token it is (401)', async ({
    page,
    agent,
  }) => {
    agent.tickets.bearer('right-key');
    await seed(page, agent, {
      connections: [{ profile: 'v2', backend: 'ticket', auth: 'shared-key', key: 'wrong-key' }],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText('The server rejected the token (401)');
    await settled(page, agent);
    // The static key has nothing to re-mint — one exchange, one refusal.
    expect(agent.tickets.attempts()).toBe(1);
    expect(agent.tickets.issued()).toBe(0);
  });
});
