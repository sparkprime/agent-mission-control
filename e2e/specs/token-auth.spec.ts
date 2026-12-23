import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';

/**
 * The token-endpoint authentication: the browser signs in to a URL whose
 * answer carries a bearer token, and the token goes to the ticket exchange as
 * the Bearer credential. The mint asks with POST — the OAuth token endpoint's
 * method — and the fake minter answers nothing else, so every mint here
 * proves the method. The mint is one request per expiry window however
 * often sockets reconnect, one re-mint when the server rejects a token as
 * stale, and the stated failure meanings when the endpoint is unreachable,
 * refuses the browser, does not accept the method, or answers no token.
 */
test.describe('token endpoint authentication', () => {
  test('a token is minted once and held across reconnects', async ({ page, agent }) => {
    agent.tickets.bearer('corp-token');
    agent.tokens.serve(['corp-token']);
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(1);
    expect(agent.tickets.issued()).toBe(1);

    // A dropped socket reconnects on the cached token: only the ticket —
    // single-use as it is — is fetched again.
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(1);
    expect(agent.tickets.issued()).toBe(2);
  });

  test('a token past its stated lifetime is re-minted, and the mint carries the browser session', async ({
    page,
    agent,
  }) => {
    // A 1-second stated lifetime is inside the holding margin, so every
    // socket mints a fresh token.
    agent.tickets.bearer('corp-token');
    agent.tokens.serve(['corp-token'], { expiresIn: 1 });
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(1);

    // The second mint answers only when the request carries the cookie the
    // first one set: the browser sends its credentials to the endpoint, the
    // one requirement the corp sign-in cannot work without.
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(2);
    expect(agent.tickets.redeemed()).toBe(2);
  });

  test('a token the server rejects is re-minted once and then accepted', async ({
    page,
    agent,
  }) => {
    // The minter serves a stale token first, the fresh one from the second
    // mint — a rotation this browser missed.
    agent.tickets.bearer('fresh');
    agent.tokens.serve(['stale', 'fresh']);
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    // One refused exchange, one accepted — and the refused one cost a
    // re-mint before it was retried.
    expect(agent.tokens.issued()).toBe(2);
    expect(agent.tickets.attempts()).toBe(2);
    expect(agent.tickets.issued()).toBe(1);
  });

  test('a token the server rejects twice is stated, not retried', async ({ page, agent }) => {
    agent.tickets.bearer('fresh');
    agent.tokens.serve(['stale']);
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    // The re-mint's token is refused like the first: the token the endpoint
    // stands behind is the wrong one, and no retry can change it.
    await expect(conn.errorPane).toContainText('The server rejected the token (401)');
    await expect(conn.reconnectButton).toBeVisible();
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(2);
    expect(agent.tickets.attempts()).toBe(2);
    expect(agent.tickets.issued()).toBe(0);
  });

  test('a minter that refuses the browser states the sign-in failure', async ({ page, agent }) => {
    agent.tokens.refuse();
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText('answered 401: the browser is not signed in to it');
    await settled(page, agent);
    // The ticket exchange was never reached.
    expect(agent.tokens.issued()).toBe(1);
    expect(agent.tickets.attempts()).toBe(0);
  });

  test('a minter that does not accept POST is stated as the method mismatch it is', async ({
    page,
    agent,
  }) => {
    // The minter answers GET only. The mint's POST is refused with 405,
    // and the connect states the method mismatch, not a sign-in failure.
    agent.tokens.serve(['corp-token'], { method: 'get' });
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText('answered 405');
    await expect(conn.errorPane).toContainText('does not accept POST');
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(0);
    expect(agent.tickets.attempts()).toBe(0);
  });

  test('the mint sends the configured request headers', async ({ page, agent }) => {
    // A minter that parses by content type, and a header of the deployment's
    // own that makes the mint preflight first: both ride along on the mint,
    // and the endpoint allows them like the ticket's always did.
    agent.tickets.bearer('corp-token');
    agent.tokens.serve(['corp-token']);
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
          tokenHeaders: 'Content-Type: application/x-www-form-urlencoded\nX-Corp-Header: sso-1',
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    const headers = agent.tokens.lastHeaders();
    expect(headers?.['content-type']).toBe('application/x-www-form-urlencoded');
    expect(headers?.['x-corp-header']).toBe('sso-1');
    expect(headers?.accept).toBe('application/json');
    expect(agent.tokens.issued()).toBe(1);
  });

  test('an unreachable minter states the three meanings', async ({ page, agent }) => {
    // An https token URL against the plain-http fake: the mint fails at the
    // TLS handshake, which the page sees exactly like an unreachable
    // endpoint, an untrusted certificate, or a CORS refusal.
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2').replace('http://', 'https://'),
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText('Could not reach the token endpoint at https://');
    await settled(page, agent);
    expect(agent.tickets.attempts()).toBe(0);
  });

  test('a minter answer without a token is stated as the malformed answer it is', async ({
    page,
    agent,
  }) => {
    agent.tokens.serve(['x'], { shape: 'tokenless' });
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.errorPane).toContainText(
      "answered no token: expected JSON with a string at 'access_token'",
    );
    await settled(page, agent);
    expect(agent.tickets.attempts()).toBe(0);
  });

  test('a token whose expiry lives in its own JWT claims is held for them', async ({
    page,
    agent,
  }) => {
    // The answer states no lifetime; the token is a JWT whose exp is 4
    // seconds out — inside the holding margin, so every socket re-mints.
    // The fallback lifetime would hold it for an hour, so a held token here
    // is the JWT claim being read. The ticket endpoint validates whatever
    // the minter served: the JWT is fresh each mint, so no test can name it.
    agent.tickets.bearerMinted();
    agent.tokens.serve(['jwt-token'], { shape: 'jwt', expiresIn: 4 });
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(1);
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(2);
  });

  test('a token that states no lifetime anywhere is held for the fallback', async ({
    page,
    agent,
  }) => {
    // No expires_in, no JWT claims: the configured fallback (a seeded minute)
    // is the only lifetime, and it outlasts the reconnect.
    agent.tickets.bearer('bare-token');
    agent.tokens.serve(['bare-token'], { shape: 'bare' });
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
          fallbackMinutes: 1,
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(1);
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    // One token served both sockets; only the ticket was fetched again.
    expect(agent.tokens.issued()).toBe(1);
    expect(agent.tickets.redeemed()).toBe(2);
  });

  test('the advanced paths read a non-standard minter', async ({ page, agent }) => {
    // The answer nests the token and states its lifetime under names of its
    // own; the connection's advanced paths read exactly those.
    agent.tickets.bearer('tok-nested');
    agent.tokens.serve(['tok-nested'], { shape: 'nested', expiresIn: 1 });
    await seed(page, agent, {
      connections: [
        {
          profile: 'v2',
          backend: 'ticket',
          auth: 'token-endpoint',
          tokenUrl: agent.tokenUrl('v2'),
          tokenPath: 'data.accessToken',
          expiresInPath: 'data.ttl',
          fallbackMinutes: 45,
        },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(1);

    // The stated 1-second lifetime is inside the holding margin, so the
    // reconnect re-mints through the same paths.
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.tokens.issued()).toBe(2);
    expect(agent.tickets.redeemed()).toBe(2);
  });
});
