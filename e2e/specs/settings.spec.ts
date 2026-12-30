import { test, expect, settled, attachOracles } from '../fixtures';
import type { Page } from '@playwright/test';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { SettingsPage, SessionPage, Transcript } from '../pages/session';
import { ConnectionsPage } from '../pages/connections';
import { menu } from '../pages/menu';
import { openSeededSession } from '../pages/flows';
import type { PersistedUsage } from '../../src/app/core/persistence/local-storage';

/**
 * Settings and persistence: display preferences persist, auto-connect
 * behavior, what a reload keeps, unreadable or old-versioned storage
 * documents, the usage cache in the shared document, and the two documents
 * across two tabs — the shared one merges, the tab one stays per tab (see
 * `docs/decisions/multi-tab-persistence.md`).
 */

/** The shared document's key, mirrored from `local-storage.ts`. */
const DOC_KEY = 'agent-mission-control:v1';

/**
 * A fresh session on the `v2` connection, created through the rail as a user
 * does, with its id parsed from the URL the app navigated to. Its history
 * starts empty, so what a spec pushes is all it will ever replay.
 */
async function newEmptySession(page: Page): Promise<string> {
  const rail = new Rail(page);
  const conn = rail.connection('fake-v2');
  await conn.expand();
  const project = conn.project('notes');
  await project.expand();
  await project.newSessionLink.click();
  const session = new SessionPage(page);
  await session.composer.textarea.waitFor({ state: 'visible' });
  return page.evaluate(() => location.pathname.match(/\/s\/([^/?]+)/)?.[1] ?? '');
}

/** The cached usage report the app wrote for a session, if it wrote one. */
async function cachedUsage(page: Page, sessionId: string): Promise<PersistedUsage | null> {
  return page.evaluate(
    ({ key, id }) => {
      const doc: { usage?: Record<string, Record<string, unknown>> } = JSON.parse(
        localStorage.getItem(key) ?? '{}',
      );
      for (const per of Object.values(doc.usage ?? {})) {
        const entry = per[id];
        if (entry) return entry as PersistedUsage;
      }
      return null;
    },
    { key: DOC_KEY, id: sessionId },
  );
}

/** Rewrite fields of the cached report behind the app's back, as a stale entry would be. */
async function rewriteCachedUsage(
  page: Page,
  sessionId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(
    ({ key, id, patch }) => {
      const doc: { usage?: Record<string, Record<string, unknown>> } = JSON.parse(
        localStorage.getItem(key) ?? '{}',
      );
      for (const per of Object.values(doc.usage ?? {})) {
        if (per[id]) Object.assign(per[id], patch);
      }
      localStorage.setItem(key, JSON.stringify(doc));
    },
    { key: DOC_KEY, id: sessionId, patch },
  );
}

test.describe('settings and persistence', () => {
  test('display preferences persist across reload', async ({ page, agent, allow }) => {
    await seed(page, agent);
    const settings = new SettingsPage(page);
    await page.goto('/settings');
    await settings.themeSelect.selectOption('dark');
    // The reload closes the app's socket before the new page reconnects.
    allow.socketClose();
    await page.reload();
    await expect(settings.heading).toBeVisible();
    await expect(settings.themeSelect).toHaveValue('dark');
    await settled(page, agent);
  });

  test('theme and density apply to the document element', async ({ page, agent }) => {
    await seed(page, agent);
    const settings = new SettingsPage(page);
    const theme = () => page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    const density = () =>
      page.evaluate(() => document.documentElement.getAttribute('data-density'));
    await page.goto('/settings');
    // No override: the stylesheet's own rules decide.
    expect(await theme()).toBeNull();
    expect(await density()).toBeNull();
    await settings.themeSelect.selectOption('light');
    await expect.poll(theme).toBe('light');
    await settings.themeSelect.selectOption('dark');
    await expect.poll(theme).toBe('dark');
    // `system` removes the override again.
    await settings.themeSelect.selectOption('system');
    await expect.poll(theme).toBeNull();
    await settings.densitySelect.selectOption('compact');
    await expect.poll(density).toBe('compact');
    await settings.densitySelect.selectOption('comfortable');
    await expect.poll(density).toBeNull();
    await settled(page, agent);
  });

  test('the diff view preference round-trips', async ({ page, agent, allow }) => {
    await seed(page, agent);
    const settings = new SettingsPage(page);
    await page.goto('/settings');
    await settings.diffViewSelect.selectOption('split');
    await expect(settings.diffViewSelect).toHaveValue('split');
    allow.socketClose();
    await page.reload();
    await expect(settings.diffViewSelect).toHaveValue('split');
    await settled(page, agent);
  });

  test('enabling browser notifications asks permission and keeps the preference', async ({
    page,
    agent,
    allow,
  }) => {
    // A second named exception (see the spec file's header note): the
    // permission prompt is the browser's own UI, reachable from a test only
    // by replacing `window.Notification`, here with a recorder whose
    // permission reads `default` and whose request answers `granted`.
    await page.addInitScript(() => {
      const w = window as unknown as { __amcPermissionAsked: number };
      w.__amcPermissionAsked = 0;
      window.Notification = class {
        static get permission(): NotificationPermission {
          return 'default';
        }
        static requestPermission(): Promise<NotificationPermission> {
          w.__amcPermissionAsked += 1;
          return Promise.resolve('granted');
        }
        constructor(title: string, options?: NotificationOptions) {
          void title;
          void options;
        }
      } as unknown as typeof Notification;
    });
    await seed(page, agent);
    const settings = new SettingsPage(page);
    await page.goto('/settings');
    await settings.notificationsCheckbox.check();
    await expect(settings.notificationsCheckbox).toBeChecked();
    expect(
      await page.evaluate(
        () => (window as unknown as { __amcPermissionAsked: number }).__amcPermissionAsked ?? 0,
      ),
    ).toBe(1);
    // The preference is what persists; the reload keeps it.
    allow.socketClose();
    await page.reload();
    await expect(settings.notificationsCheckbox).toBeChecked();
    await settled(page, agent);
  });

  test('auto-connect connects every enabled connection without expanding rows', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, {
      connections: [
        { profile: 'v2', name: 'primary', hostAlias: 'primary-host' },
        { profile: 'v1', name: 'legacy', hostAlias: 'legacy-host' },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    for (const name of ['primary', 'legacy']) {
      await expect(rail.connection(name).row).toHaveAttribute('title', /Connected/);
      await expect(rail.connection(name).section).toHaveAttribute('aria-expanded', 'false');
    }
    await settled(page, agent);
    // The v2 agent connects with one initialize; the v1 agent with the
    // negotiation fallback's two (the v2-shaped probe, then the v1-shaped
    // retry on a fresh socket).
    expect(
      agent.log
        .entries()
        .filter((e) => e.dir === 'in' && e.method === 'initialize' && e.profile === 'v2'),
    ).toHaveLength(1);
    expect(
      agent.log
        .entries()
        .filter((e) => e.dir === 'in' && e.method === 'initialize' && e.profile === 'v1'),
    ).toHaveLength(2);
  });

  test('auto-connect off leaves connections idle until clicked', async ({ page, agent }) => {
    await seed(page, agent, { prefs: { autoConnect: false } });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await expect(conn.row).toHaveAttribute('title', /Not connected/);
    expect(agent.log.count('initialize')).toBe(0);
    // Expanding the row connects on demand.
    await conn.expand();
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await settled(page, agent);
    expect(agent.log.count('initialize')).toBe(1);
  });

  test('a reload restores only what the thin client stores', async ({ page, agent, allow }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('agent-mission-control');
    await project.expand();
    const row = project.sessionRow('Fix auth bug');
    await row.click();
    const textarea = page.getByLabel('Message');
    await textarea.waitFor({ state: 'visible' });
    await textarea.fill('an unsent draft');
    // The draft text lives in the shared document: a reload keeps it. The
    // reload also closes the app's socket before the new page reconnects.
    allow.socketClose();
    await page.reload();
    await expect(textarea).toHaveValue('an unsent draft');
    // The rail expansion state and the connection are restored.
    await expect(rail.connection('fake-v2').section).toHaveAttribute('aria-expanded', 'true');
    await expect(project.sessionRow('Fix auth bug')).toBeVisible();
    await settled(page, agent);
  });

  test('a corrupt storage document loads safely', async ({ page, agent }) => {
    // Seed first, then corrupt: the seed's marker stops it from re-running,
    // so the corrupt document is what the app actually loads.
    await seed(page, agent);
    await page.addInitScript(
      (payload: { key: string; raw: string }) => {
        try {
          localStorage.setItem(payload.key, payload.raw);
        } catch {
          // ignore
        }
      },
      { key: 'agent-mission-control:v1', raw: '{"version":1,"connections":CORRUPT' },
    );
    await page.goto('/');
    // Fresh document: the onboarding page is shown, no crash.
    await expect(page.getByRole('heading', { name: 'Mission Control' })).toBeVisible();
    await expect(page.getByText('Add a connection')).toBeVisible();
    await settled(page, agent);
  });

  test('an old-versioned storage document migrates', async ({ page, agent }) => {
    const [connection] = await seed(page, agent);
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
          version: 0,
          connections: [
            {
              id: connection.id,
              name: connection.name,
              url: connection.url,
              enabled: true,
              order: 0,
            },
          ],
          rail: { connections: {}, projects: {} },
          prefs: {},
        }),
      },
    );
    await page.goto('/');
    const rail = new Rail(page);
    await expect(rail.connection(connection.name).row).toBeVisible();
    await settled(page, agent);
  });

  test('a quota error on write does not crash and does not persist', async ({
    page,
    agent,
    allow,
  }) => {
    // A named exception to "no mocks below the DOM": Storage.setItem
    // throws as if the quota were exceeded. The browser-API patches in
    // `attention.spec.ts` (tab visibility, notifications) and this file's
    // notification permission stub are the others; see `e2e/specs/README.md`.
    await page.addInitScript(`
      (() => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function () {
          throw new DOMException('QuotaExceededError', 'QuotaExceededError');
        };
        void original;
      })();
    `);
    await page.goto('/settings');
    const settings = new SettingsPage(page);
    await settings.themeSelect.selectOption('dark');
    // The app still works for this tab: a failed save is swallowed.
    await expect(settings.themeSelect).toHaveValue('dark');
    // The reload closes the app's socket before the new page reconnects.
    allow.socketClose();
    await page.reload();
    // Nothing could be written: the preference is back to the default.
    await expect(settings.themeSelect).toHaveValue('system');
    await settled(page, agent);
  });

  test('a connection added in one tab appears in the other, and its removal reaches it too', async ({
    page,
    context,
    agent,
    oracleState,
    allow,
  }) => {
    await seed(page, agent);
    const connections = new ConnectionsPage(page);
    await page.goto('/settings');
    // The context-level seed reaches a second page: both tabs boot from the
    // same shared document, each with its own socket.
    const page2 = await context.newPage();
    attachOracles(page2, agent, oracleState);
    await page2.goto('/settings');
    const connections2 = new ConnectionsPage(page2);
    await expect(connections.card('fake-v2').statusBadge).toHaveText(/ready/);
    await expect(connections2.card('fake-v2').statusBadge).toHaveText(/ready/);
    // Added there...
    await connections2.addButton.click();
    await connections2.dialog.fill('added elsewhere', agent.url('v1'));
    await connections2.dialog.save.click();
    await expect(connections2.dialog.root).toBeHidden();
    // ...it appears here without a reload: a tab that only reads follows the
    // shared document. Auto-connect is a load-time act, so the new row starts
    // idle in both tabs.
    await expect(connections.card('added elsewhere').statusBadge).toHaveText(/idle/);
    // Removed there — the confirm dialog accepts, and the removal closes the
    // sockets of the connection in both tabs — ...
    allow.socketClose();
    page2.once('dialog', (d) => void d.accept());
    await connections2.card('added elsewhere').menuButton.click();
    await menu(page2).item('Remove').click();
    await expect(connections2.card('added elsewhere').root).toHaveCount(0);
    // ...the removal reaches this tab too, and the tab keeps working.
    await expect(connections.card('added elsewhere').root).toHaveCount(0);
    await expect(connections.card('fake-v2').statusBadge).toHaveText(/ready/);
    await settled(page, agent);
    await settled(page2, agent);
    await page2.close();
  });

  test('rail expansion is per tab: the other tab stays collapsed, a reload keeps it', async ({
    page,
    context,
    agent,
    oracleState,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const page2 = await context.newPage();
    attachOracles(page2, agent, oracleState);
    await page2.goto('/');
    const conn = rail.connection('fake-v2');
    const conn2 = new Rail(page2).connection('fake-v2');
    // Auto-connect connects without expanding: both tabs start collapsed.
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await expect(conn.section).toHaveAttribute('aria-expanded', 'false');
    await expect(conn2.section).toHaveAttribute('aria-expanded', 'false');
    // Expanding here leaves the other tab alone...
    await conn.expand();
    await expect(conn.section).toHaveAttribute('aria-expanded', 'true');
    await expect(conn2.section).toHaveAttribute('aria-expanded', 'false');
    // ...and survives a reload of this tab, not of the other.
    allow.socketClose();
    await page.reload();
    await expect(conn.section).toHaveAttribute('aria-expanded', 'true');
    await expect(conn2.section).toHaveAttribute('aria-expanded', 'false');
    await settled(page, agent);
    await settled(page2, agent);
    await page2.close();
  });

  test('editing a connection removed in another tab reports the conflict and writes nothing', async ({
    page,
    context,
    agent,
    oracleState,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/settings');
    const connections = new ConnectionsPage(page);
    const page2 = await context.newPage();
    attachOracles(page2, agent, oracleState);
    await page2.goto('/settings');
    // The dialog reads the connection...
    await connections.card('fake-v2').editButton.click();
    await expect(connections.dialog.root).toContainText('Edit ACP Connection');
    // ...the other tab removes it while the dialog is open. The removal
    // closes this tab's socket for the connection too.
    allow.socketClose();
    page2.once('dialog', (d) => void d.accept());
    await new ConnectionsPage(page2).card('fake-v2').menuButton.click();
    await menu(page2).item('Remove').click();
    // The card is gone here as well, but the open dialog survives...
    await expect(connections.card('fake-v2').root).toHaveCount(0);
    // ...and saving the stale draft cannot resurrect the connection: the
    // dialog says so and stays open.
    await connections.dialog.save.click();
    await expect(connections.dialog.root).toContainText('removed in another tab');
    await settled(page, agent);
    await settled(page2, agent);
    await page2.close();
  });

  test('block expansion survives a reload of the tab, and a fresh tab starts at the preference', async ({
    page,
    context,
    agent,
    oracleState,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const opened = await openSeededSession(page, agent);
    const transcript = new Transcript(page);
    // The thought starts collapsed (the preference says so).
    await expect(transcript.thoughtHead).toHaveAttribute('aria-expanded', 'false');
    // Open it...
    await transcript.thoughtHead.click();
    await expect(transcript.thoughtBody).toContainText('failing test');
    // ...reload: the replayed entities carry the same keys, so this tab's
    // memory of the expansion applies. The reload closes the app's socket
    // before the new page reconnects.
    allow.socketClose();
    await page.reload();
    await expect(transcript.thoughtBody).toContainText('failing test');
    // A fresh tab on the same URL starts from the preference: its
    // `sessionStorage` is empty, whatever this tab remembers.
    const page2 = await context.newPage();
    attachOracles(page2, agent, oracleState);
    allow.socketClose();
    await page2.goto(
      `/c/${opened.connectionId}/d/${encodeURIComponent(opened.cwd)}/s/${opened.sessionId}`,
    );
    const transcript2 = new Transcript(page2);
    await expect(transcript2.thoughtHead).toHaveAttribute('aria-expanded', 'false');
    await expect(transcript2.thoughtBody).toBeHidden();
    await settled(page, agent);
    await settled(page2, agent);
    await page2.close();
  });

  test('a reload keeps the last usage report when the agent never replays one', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const sessionId = await newEmptySession(page);
    const session = new SessionPage(page);

    // This harness reports usage live but never records it: a reload replays
    // none of it.
    agent.usageLiveOnly(sessionId);
    agent.push(sessionId, {
      sessionUpdate: 'usage_update',
      used: 100_000,
      size: 200_000,
      cost: { amount: 1.25, currency: 'USD' },
    });
    await expect(session.usageMeter).toHaveAttribute('title', /\(50%\) · \$1\.25$/);
    await expect(session.costLabel).toHaveText('$1.25');
    // A report without a cost keeps the previous one's.
    agent.push(sessionId, { sessionUpdate: 'usage_update', used: 120_000, size: 200_000 });
    await expect(session.usageMeter).toHaveAttribute('title', /\(60%\) · \$1\.25$/);
    await expect(session.costLabel).toHaveText('$1.25');

    // The reload closes the app's socket before the new page reconnects. The
    // reopen replays no usage and none arrives live: the meter, the cost and
    // the tooltip all come from this browser's cached report.
    allow.socketClose();
    const mark = agent.log.mark();
    await page.reload();
    // The report is fresh, so the tooltip carries no age (the `$` anchor).
    await expect(session.usageMeter).toHaveAttribute('title', /\(60%\) · \$1\.25$/);
    await expect(session.costLabel).toHaveText('$1.25');
    await settled(page, agent);
    expect(agent.log.count('session/resume', mark)).toBe(1);

    // A report cached three days ago says so: a cached number cannot pose
    // as a fresh one. (The second reload reopens the session the same way.)
    await rewriteCachedUsage(page, sessionId, {
      at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    });
    allow.socketClose();
    await page.reload();
    await expect(session.usageMeter).toHaveAttribute('title', / · reported 3d ago$/);
    await settled(page, agent);
  });

  test('a fresh tab seeds the usage meter from the shared cache', async ({
    page,
    context,
    agent,
    oracleState,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const sessionId = await newEmptySession(page);
    const session = new SessionPage(page);
    agent.usageLiveOnly(sessionId);
    agent.push(sessionId, {
      sessionUpdate: 'usage_update',
      used: 100_000,
      size: 200_000,
      cost: { amount: 1.25, currency: 'USD' },
    });
    await expect(session.usageMeter).toHaveAttribute('title', /\(50%\) · \$1\.25$/);

    const href = await page.evaluate(() => location.href);
    const page2 = await context.newPage();
    attachOracles(page2, agent, oracleState);
    await page2.goto(href);
    const session2 = new SessionPage(page2);
    await session2.composer.textarea.waitFor({ state: 'visible' });
    // This socket never saw the report live, and the reopen replays no
    // usage: the meter can only come from the shared cache.
    await expect(session2.usageMeter).toHaveAttribute('title', /\(50%\) · \$1\.25$/);
    await expect(session2.costLabel).toHaveText('$1.25');
    await settled(page, agent);
    await settled(page2, agent);
    // Closing the second tab closes its socket on purpose.
    allow.socketClose();
    await page2.close();
  });

  test('a replayed usage report overwrites a stale cached one', async ({ page, agent, allow }) => {
    await seed(page, agent);
    await page.goto('/');
    const sessionId = await newEmptySession(page);
    const session = new SessionPage(page);
    // Not flagged live-only: this report is recorded, so a reopen replays it.
    agent.push(sessionId, {
      sessionUpdate: 'usage_update',
      used: 50_000,
      size: 200_000,
      cost: { amount: 0.75, currency: 'USD' },
    });
    await expect(session.usageMeter).toHaveAttribute('title', /\(25%\) · \$0\.75$/);

    // Corrupt the cache as a stale report would be: the reload seeds 75%…
    await rewriteCachedUsage(page, sessionId, {
      used: 150_000,
      at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    });
    allow.socketClose();
    await page.reload();
    // …and the replay overwrites the seed with the agent's own report, so
    // the tooltip carries no age (the `$` anchor) and the cache holds what
    // was replayed.
    await expect(session.usageMeter).toHaveAttribute('title', /\(25%\) · \$0\.75$/);
    await expect(session.costLabel).toHaveText('$0.75');
    const cached = await cachedUsage(page, sessionId);
    expect(cached?.used).toBe(50_000);
    await settled(page, agent);
  });
});
