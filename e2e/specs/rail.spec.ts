import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { AddProjectDialog } from '../pages/add-project';
import { SessionPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import { menu } from '../pages/menu';

/**
 * Rail and projects: projects derived from `cwd`, ordering by recent
 * activity, duplicate basenames, expand/collapse persistence, and the paged
 * session list.
 */
test.describe('rail and projects', () => {
  test('seeded sessions group into projects ordered by recent activity', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.project('agent-mission-control').node).toBeVisible();
    await expect(conn.project('ui').node).toBeVisible();
    await expect(conn.project('notes').node).toBeVisible();
    // Projects are ordered by their most recent session activity.
    const labels = await conn.section.locator('div.proj-row a.proj-label').allInnerTexts();
    expect(labels).toEqual(['agent-mission-control', 'ui', 'notes']);
  });

  test('projects are derived from cwd, with a parent folder for duplicate basenames', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    // Create a session in a second folder named 'notes': both labels
    // gain a parent folder.
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await conn.addProjectButton.click();
    const dialog = new AddProjectDialog(page);
    await dialog.fill('/home/user/demo/notes');
    await dialog.create.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    // The session must outlive leaving it, so give it a turn. Navigating
    // away releases it: the app deletes the empty session and closes… no —
    // the app closes the session's socket only with the page; the release
    // deletes the empty session. The socket closes on navigation.
    allow.socketClose();
    await session.composer.send_('seed me');
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await page.goto('/');
    await conn.expand();
    await expect(conn.project('user/notes').node).toBeVisible();
    await expect(conn.project('demo/notes').node).toBeVisible();
    await settled(page, agent);
  });

  test('project expansion persists across reload', async ({ page, agent, allow }) => {
    await seed(page, agent, { connections: [{ profile: 'v2', expanded: true }] });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    const project = conn.project('agent-mission-control');
    await expect(project.node).toBeVisible();
    await project.expand();
    await expect(project.sessionRow('Fix auth bug')).toBeVisible();
    // The reload closes the app's socket before the new page reconnects.
    allow.socketClose();
    await page.reload();
    // Thin-client persistence: the rail state survives a reload.
    await expect(conn.project('agent-mission-control').sessionRow('Fix auth bug')).toBeVisible();
  });

  test('collapsing sticks for the connection and project owning the open session', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    const project = conn.project('agent-mission-control');
    // Opened through the rail: the path to the session is expanded…
    await expect(project.sessionRow('Fix auth bug')).toBeVisible();
    // …but the expansion is a one-time reveal, not a pin: collapsing the
    // project…
    await project.expandButton.click();
    await expect(project.sessionRow('Fix auth bug')).toBeHidden();
    // …and the connection that own the open session must stick. The session
    // itself is undisturbed by either collapse.
    await conn.expandButton.click();
    await expect(conn.section).toHaveAttribute('aria-expanded', 'false');
    const session = new SessionPage(page);
    await expect(session.composer.textarea).toBeVisible();
    await settled(page, agent);
  });

  test('the open session is identified in the rail', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const project = new Rail(page).connection('fake-v2').project('agent-mission-control');
    await expect(project.sessionRow('Fix auth bug')).toHaveAttribute('aria-current', 'page');
    await expect(project.sessions.locator('a.session-row[aria-current="page"]')).toHaveCount(1);
  });

  test('an empty session list shows an empty rail without errors', async ({ page, agent }) => {
    await seed(page, agent);
    agent.faults.respond('session/list', { sessions: [], nextCursor: null });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.section.locator('div.proj-row')).toHaveCount(0);
    await expect(conn.addProjectButton).toBeVisible();
    await settled(page, agent);
  });

  test('Show older pages the session list (five per page)', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    // 14 seeded sessions, five per page: the connection-level
    // "Show older" continues the unfiltered list until it runs out.
    await expect(conn.showOlder).toBeVisible();
    const mark = agent.log.mark();
    await conn.showOlder.click();
    await expect(conn.showOlder).toBeVisible();
    await conn.showOlder.click();
    await expect(conn.showOlder).toBeHidden();
    await settled(page, agent);
    // Exactly the two remaining pages were fetched.
    expect(agent.log.count('session/list', mark)).toBe(2);
  });

  test('a failing session list at load is graceful', async ({ page, agent }) => {
    await seed(page, agent);
    agent.faults.error('session/list', { code: -32000, message: 'oracle: list is down' });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    // Connected (initialize succeeded), just no sessions — and no spinner
    // stuck, no crash.
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await expect(conn.section.locator('div.proj-row')).toHaveCount(0);
    await expect(conn.addProjectButton).toBeVisible();
    await settled(page, agent);
  });

  test('a failing second page does not blank the sessions already listed', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('agent-mission-control');
    await project.expand();
    // The project's first page: every one of its sessions.
    await expect(project.sessions.locator('a.session-row')).toHaveCount(5);
    // Register the fault mid-flight: the project page loaded fine, the
    // connection-level continuation fails. The project keeps the sessions it already
    // listed instead of being blanked.
    agent.faults.error('session/list', { code: -32000, message: 'oracle: page 2 failed' });
    await conn.showOlder.click();
    await expect(project.sessions.locator('a.session-row')).toHaveCount(5);
    await expect(conn.showOlder).toBeEnabled();
    await settled(page, agent);
  });

  test.describe('session row actions', () => {
    test('the menu offers open in a new tab, copy id and delete', async ({ page, agent }) => {
      await seed(page, agent);
      await page.goto('/');
      const conn = new Rail(page).connection('fake-v2');
      await conn.expand();
      const project = conn.project('agent-mission-control');
      await project.expand();
      await project.sessionRow('Fix auth bug').hover();
      await project.sessionActions('Fix auth bug').click();
      await expect(menu(page).item('Open in new tab')).toBeEnabled();
      await expect(menu(page).item('Copy session id')).toBeEnabled();
      await expect(menu(page).item('Delete')).toBeEnabled();
      await settled(page, agent);
    });

    test('Delete asks first, then removes the session on the agent', async ({ page, agent }) => {
      await seed(page, agent);
      await page.goto('/');
      const conn = new Rail(page).connection('fake-v2');
      await conn.expand();
      const project = conn.project('agent-mission-control');
      await project.expand();
      const row = project.sessionRow('Fix auth bug');
      const confirmations: string[] = [];

      // Declining keeps the session.
      page.once('dialog', (dialog) => {
        confirmations.push(dialog.message());
        void dialog.dismiss();
      });
      await row.hover();
      await project.sessionActions('Fix auth bug').click();
      await menu(page).item('Delete').click();
      await expect.poll(() => confirmations).toHaveLength(1);
      expect(confirmations[0]).toContain('Delete this session');
      await expect(row).toBeVisible();
      expect(agent.log.count('session/delete')).toBe(0);

      // Accepting removes it.
      page.once('dialog', (dialog) => void dialog.accept());
      await row.hover();
      await project.sessionActions('Fix auth bug').click();
      await menu(page).item('Delete').click();
      await expect(row).toHaveCount(0);
      await settled(page, agent);
      expect(agent.log.count('session/delete')).toBe(1);
    });

    test('Delete is unavailable when the agent cannot delete sessions', async ({ page, agent }) => {
      // The minimal v1 agent advertises `session/list` and nothing else.
      await seed(page, agent, { connections: [{ profile: 'v1-minimal' }] });
      await page.goto('/');
      const conn = new Rail(page).connection('fake-v1-minimal');
      await conn.expand();
      const project = conn.project('agent-mission-control');
      await project.expand();
      await project.sessionRow('Fix auth bug').hover();
      await project.sessionActions('Fix auth bug').click();
      await expect(menu(page).item('Delete')).toBeDisabled();
      await settled(page, agent);
    });
  });
});
