import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';

/**
 * Negotiation: version selection at connect. The fallback branches that
 * do not have their own profile are reached with scoped faults on the
 * first socket.
 */
test.describe('negotiation', () => {
  test('a v2 agent connects directly', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.log.count('initialize')).toBe(1);
  });

  test('a v1 agent answers the v2-shaped initialize with version 1 and connects via the fallback', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v1');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await expect(conn.statusText).toContainText('mock-agent-v1');
    await settled(page, agent);
    // Two initialize handshakes: the v2-shaped one (answered with version 1,
    // socket disposed) and the v1-shaped retry on a fresh socket.
    expect(agent.log.count('initialize')).toBe(2);
  });

  test('an error on the first socket is retried on a fresh one', async ({ page, agent }) => {
    agent.faults.error(
      'initialize',
      { code: -32001, message: 'oracle: v2 not welcome here' },
      { socket: 'first' },
    );
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.log.count('initialize')).toBe(2);
  });

  test('an unknown protocol version falls back to the v1 handshake', async ({ page, agent }) => {
    // First socket answers the v2-shaped initialize with an unknown version;
    // the client then tries the v1 handshake, which the canned response
    // on the second socket accepts as a real v1 agent.
    agent.faults.respond(
      'initialize',
      { protocolVersion: 99, info: { name: 'odd' }, capabilities: {} },
      { socket: 'first' },
    );
    agent.faults.respond(
      'initialize',
      {
        protocolVersion: 1,
        agentInfo: { name: 'canned-v1', version: '0.0.1' },
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true },
          mcpCapabilities: { http: true },
          sessionCapabilities: {
            list: {},
            delete: {},
            close: {},
            resume: {},
            additionalDirectories: {},
          },
        },
      },
      { socket: 'second' },
    );
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await expect(conn.statusText).toContainText('canned-v1');
    await settled(page, agent);
    expect(agent.log.count('initialize')).toBe(2);
  });

  test('a hanging initialize times out with a visible error', async ({ page, agent }) => {
    // Hang initialize on every socket: attempt 1 times out, and so does the
    // v1-shaped retry — the timeout surfaces as the connection's error.
    agent.faults.hang('initialize');
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Connecting/);
    // Wait out both 15 s initialize timeouts in real time: the fake
    // clock's fastForward does not reach the SDK stream's handshake timers.
    // No expansion here: expanding is the user's retry, and this test is
    // about the timeout surfacing, not the recovery.
    await expect(conn.row).toHaveAttribute('title', /timed out/, { timeout: 45_000 });
    // The row's expand is the retry: it opens a third socket, which hangs
    // the same way — the error is honest about that.
    await conn.expand();
    await expect(conn.row).toHaveAttribute('title', /Connecting|timed out/);
  });

  test('a socket that dies during the first initialize is retried with the v1 handshake', async ({
    page,
    agent,
  }) => {
    // An agent that closes the socket on a v2-shaped initialize it does not
    // understand never sees the v1 handshake unless the client tries again
    // on a fresh socket. The drop is one-shot, so the second socket works.
    agent.faults.dropSockets({ onMethod: 'initialize' });
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.log.count('initialize')).toBe(2);
  });
});
