import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';

/**
 * The oracle proof: each generic oracle is shown to fire, using only
 * test-side means. The `oracle` fixture reports what fired
 * (`expectViolation`); every trigger is then acknowledged, because teardown
 * would otherwise fail the test on it — which is what proves the oracle works.
 */
test.describe('generic oracles', () => {
  test('an uncaught page error surfaces as a console error', async ({ page, oracle }) => {
    // With `provideBrowserGlobalErrorListeners` Angular intercepts
    // uncaught errors through its global handlers and reports them via
    // `console.error`, so the console oracle is the one that fires; the
    // `pageerror` listener stays for errors Angular does not intercept.
    await page.goto('/');
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error('oracle-proof: uncaught');
      }, 0);
    });
    await oracle.expectViolation('console-error', /oracle-proof: uncaught/);
    oracle.acknowledge('console-error', /oracle-proof: uncaught/);
  });

  test('a console.error is recorded', async ({ page, oracle }) => {
    await page.goto('/');
    await page.evaluate(() => {
      console.error('oracle-proof: console error');
    });
    await oracle.expectViolation('console-error', /oracle-proof: console error/);
    oracle.acknowledge('console-error', /oracle-proof: console error/);
  });

  test('a CSP violation is recorded and the payload does not run', async ({ page, oracle }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const script = document.createElement('script');
      script.textContent = 'window.__amc = "csp-probe"';
      document.head.appendChild(script);
    });
    await oracle.expectViolation('csp', /script/);
    // Never executed: the CSP blocked it.
    expect(await page.evaluate('window.__amc')).toBeUndefined();
    oracle.acknowledge('csp');
    // The browser also reports the block on the console as an error.
    await oracle.expectViolation('console-error', /inline script/);
    oracle.acknowledge('console-error', /inline script/);
  });

  test('a busy loop trips the long-task oracle and the renderer wedge bound', async ({
    page,
    agent,
    oracle,
  }) => {
    await page.goto('/');
    // A synchronous busy loop inside `evaluate`: it blocks the renderer —
    // `settled()`'s probe must time out and fail *naming the wedge*, not an
    // unrelated timeout. Longer than the renderer bound plus the quiet
    // window, so the outcome is not a race.
    const busy = page.evaluate(() => {
      const start = Date.now();
      while (Date.now() - start < 4000) {
        /* spin */
      }
      return Date.now() - start;
    });
    await expect(settled(page, agent)).rejects.toThrow(/\[oracle: renderer\].*wedged/);
    expect(await busy).toBeGreaterThanOrEqual(4000);
    // The wedge oracle fired at the `settled` call: acknowledge what the
    // proof has shown so the teardown passes.
    oracle.acknowledge('renderer', /wedged/);
  });

  test('a long frame trips the long-task oracle', async ({ page, oracle }) => {
    await page.goto('/');
    // A busy loop inside a page timer callback: it blocks a real rendering
    // frame — the PerformanceObserver reports it over the console, and the
    // oracle records it over budget. (A CDP-evaluate spin does not
    // block a frame in the headless shell; a page timer does.)
    const busy = page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          setTimeout(() => {
            const start = Date.now();
            while (Date.now() - start < 1500) {
              /* spin */
            }
            resolve(Date.now() - start);
          }, 100);
        }),
    );
    await oracle.expectViolation('longtask-per', /long task of/);
    expect(await busy).toBeGreaterThanOrEqual(1500);
    oracle.acknowledge('longtask-per');
    oracle.acknowledge('longtask-total');
  });

  test('an off-origin request from the page is recorded', async ({ page, oracle }) => {
    await page.goto('/');
    // An https: image (img-src allows https:, so it is not CSP-blocked):
    // the request fires, the off-origin oracle records it. This is the
    // "image auto-load" class of bug.
    await page.evaluate(() => {
      const img = document.createElement('img');
      img.src = 'https://off-origin.invalid/oracle-proof.png';
      document.body.appendChild(img);
    });
    await oracle.expectViolation('off-origin', /off-origin\.invalid/);
    oracle.acknowledge('off-origin');
  });

  test('a request storm over a raw WebSocket trips the call cap', async ({
    page,
    agent,
    oracle,
    allow,
  }) => {
    await seed(page, agent);
    allow.duplicateRequest(); // the storm is intentionally identical requests
    await page.goto('/');
    // The page opens a raw WebSocket to the agent and bursts past the
    // per-method cap: the excess is answered with an error so a
    // runaway loop ends, and the violation names the method and count.
    const answered = await page.evaluate(async (url: string) => {
      const socket = new WebSocket(url);
      await new Promise((resolve, reject) => {
        socket.onopen = () => resolve(null);
        socket.onerror = () => reject(new Error('socket failed'));
      });
      const responses = new Map<number, unknown>();
      socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number };
        if (message.id !== undefined) responses.set(message.id, message);
      };
      for (let id = 1; id <= 40; id++) {
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/list', params: {} }));
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      socket.close();
      return responses.size;
    }, agent.url('v2'));
    // Every request was settled: the cap answered the excess with errors.
    expect(answered).toBe(40);
    await oracle.expectViolation('rpc-cap', /session\/list: \d+ calls \(cap \d+\)/);
    oracle.acknowledge('rpc-cap');
    // The burst socket was closed from the page; acknowledge the close.
    oracle.acknowledge('socket-close');
  });

  test('a server-side socket close the test did not declare is recorded', async ({
    page,
    agent,
    oracle,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
    agent.forceCloseSockets();
    await oracle.expectViolation('socket-close', /closed unexpectedly/);
    oracle.acknowledge('socket-close');
    // And the app did the right thing: it reconnected.
    await expect(rail.connection('fake-v2').row).toHaveAttribute('title', /Connected/);
  });
});
