import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { AddProjectDialog } from '../pages/add-project';
import { SessionPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import { LandingPage } from '../pages/landing';
import { menu } from '../pages/menu';

/**
 * Rail and projects: projects derived from `cwd`, ordering by recent
 * activity, duplicate basenames, expand/collapse persistence, and the paged
 * session list.
 */
test.describe('rail and projects', () => {
  test('seeded projects nest in the folder tree', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    // The seeded directories share '/home/user', which shows as one row.
    await expect(conn.folderRow('/home/user')).toBeVisible();
    // Sibling directories sort by name, and 'ui' nests under
    // 'agent-mission-control': its row waits behind the parent's chevron,
    // like every directory's children wait behind their row.
    await expect(conn.project('agent-mission-control').node).toBeVisible();
    await expect(conn.project('notes').node).toBeVisible();
    const labels = await conn.section.locator('div.proj-row .proj-label').allInnerTexts();
    expect(labels).toEqual(['agent-mission-control', 'notes']);
    // The parent's chevron carries the whole branch: the nested project
    // appears beside it, above its own sessions.
    await conn.project('agent-mission-control').expand();
    await expect(conn.section.locator('div.proj-row .proj-label')).toHaveText([
      'agent-mission-control',
      'ui',
      'notes',
    ]);
  });

  test('the folder tree is the one layout, compact and independent on each connection', async ({
    page,
    agent,
    allow,
  }) => {
    const cwd = '/work/team/tools';
    agent.addSessions('v2', [
      { cwd, title: 'Tools status' },
      { cwd: cwd + '/zeta', title: 'Zeta status' },
      { cwd: cwd + '/alpha', title: 'Alpha status' },
    ]);
    agent.addSessions('v1', [{ cwd, title: 'Other tools status' }]);
    await seed(page, agent, {
      connections: [
        { profile: 'v2', hostAlias: 'host-a', expanded: true },
        { profile: 'v1', hostAlias: 'host-b', expanded: true },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    const other = rail.connection('fake-v1');
    // The chain of folders with no projects of their own is one row, and the
    // projects under it start hidden behind it.
    const folder = conn.section.getByRole('button', { name: '/work/team', exact: true });
    const otherFolder = other.section.getByRole('button', { name: '/work/team', exact: true });
    await expect(folder).toBeVisible();
    await expect(conn.project('tools').node).toBeHidden();
    await expect(otherFolder).toHaveAttribute('aria-expanded', 'false');

    // Clicking the label expands in place, and the same control collapses by keyboard.
    await folder.getByText('/work/team', { exact: true }).click();
    await expect(conn.project('tools').node).toBeVisible();
    await expect(page).toHaveURL('/');
    await folder.press('Space');
    await expect(conn.project('tools').node).toBeHidden();
    await folder.click();
    const tools = conn.project('tools');
    await expect(conn.project('alpha').node).toBeHidden();
    await tools.labelText.click();
    await expect(page).toHaveURL('/');
    // Expanded, the nested projects sit beside their parent, above its
    // own sessions.
    await expect(conn.project('alpha').node).toBeVisible();
    await expect(tools.sessionRow('Tools status')).toBeVisible();
    await expect(conn.section.locator('.proj-label, .session-title')).toHaveText([
      'tools',
      'alpha',
      'zeta',
      'Tools status',
    ]);
    await expect(otherFolder).toHaveAttribute('aria-expanded', 'false');

    // Folder expansion persists across a reload.
    allow.socketClose();
    await page.reload();
    await expect(tools.sessionRow('Tools status')).toBeVisible();
    await expect(otherFolder).toHaveAttribute('aria-expanded', 'false');
    await settled(page, agent);
  });

  test('a session deep link reveals folder ancestors once, before listing', async ({
    page,
    agent,
    allow,
  }) => {
    const cwd = 'C:\\work\\engine\\src\\repo\\packages\\widget';
    agent.addSessions('v2', [
      { cwd: 'C:\\work', title: 'Workspace status' },
      { cwd: 'C:\\work\\engine', title: 'Engine status' },
      { cwd: 'C:\\work\\engine\\src', title: 'Source status' },
      { cwd: 'C:\\work\\engine\\src\\repo', title: 'Repo status' },
      { cwd, title: 'Widget status' },
    ]);
    await seed(page, agent);
    await page.goto('/');
    const recent = new LandingPage(page).recent.filter({ hasText: 'Widget status' });
    const link = await recent.getAttribute('href');
    allow.socketClose();
    await page.goto(link!);

    const conn = new Rail(page).connection('fake-v2');
    const folder = conn.section.getByRole('button', { name: 'packages', exact: true });
    const widget = conn.project('widget');
    await expect(conn.project('C:\\work').sessionRow('Workspace status')).toBeVisible();
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
    await expect(widget.sessionRow('Widget status')).toBeVisible();
    const folderLeft = await folder.evaluate((row) => row.getBoundingClientRect().left);
    const widgetLeft = await widget.node.evaluate((row) => row.getBoundingClientRect().left);
    expect(widgetLeft).toBeGreaterThan(folderLeft);

    await expect(widget.sessionRow('Widget status')).toHaveAttribute('aria-current', 'page');
    await folder.click();
    await expect(widget.node).toBeHidden();
    await expect(new SessionPage(page).composer.textarea).toBeEnabled();
    await settled(page, agent);
  });

  test('projects are derived from cwd, and same-named directories stay distinct in the tree', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    // Create a session in a second folder named 'notes'.
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await conn.newSessionInButton.click();
    const dialog = new AddProjectDialog(page);
    await dialog.fill('/home/user/demo/notes');
    await dialog.create.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    // An empty, unprompted session is deleted on release, and the project
    // would vanish with it, so give the session a turn. The page.goto below
    // is a full load, which closes the app's socket.
    allow.socketClose();
    await session.composer.send_('seed me');
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await page.goto('/');
    await conn.expand();
    // The two 'notes' directories are distinct rows in the tree: one
    // directly under '/home/user', one under 'demo'.
    const notesRows = conn.section.locator('div.proj-row').filter({ hasText: 'notes' });
    await expect(notesRows).toHaveCount(2);
    await expect(conn.folderRow('demo')).toBeVisible();
    await settled(page, agent);
  });

  test('the directory picker scopes suggestions to the host and reuses an existing project', async ({
    page,
    agent,
  }) => {
    const otherHostPath = '/home/user/other-host-only';
    const notesPath = '/home/user/notes';
    agent.addSessions('v1', [{ cwd: otherHostPath, title: 'Elsewhere' }]);
    await seed(page, agent, {
      connections: [
        { profile: 'v1', hostAlias: 'host-other', expanded: true },
        { profile: 'v2', hostAlias: 'host-main', expanded: true },
      ],
    });
    await page.goto('/');
    const rail = new Rail(page);
    const otherConn = rail.connection('host-other');
    await otherConn.expand();
    await expect(otherConn.project('other-host-only').node).toBeVisible();
    const conn = rail.connection('host-main');
    await conn.expand();
    const notes = conn.project('notes');
    await expect(notes.node).toBeVisible();

    await conn.newSessionInButton.click();
    const dialog = new AddProjectDialog(page);
    await expect(dialog.directorySuggestions).toHaveCount(3);
    await expect(dialog.directorySuggestions.filter({ hasText: otherHostPath })).toHaveCount(0);
    await dialog.directorySuggestions.filter({ hasText: notesPath }).click();
    await expect(dialog.pathField).toHaveValue(notesPath);
    await dialog.create.click();
    await expect(new SessionPage(page).composer.textarea).toBeEnabled();
    await expect(notes.sessionRow('Untitled')).toHaveAttribute('aria-current', 'page');
  });

  test('project expansion persists across reload', async ({ page, agent, allow }) => {
    await seed(page, agent, { connections: [{ profile: 'v2', expanded: true }] });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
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
    await expect(conn.newSessionInButton).toBeVisible();
    await settled(page, agent);
  });

  test('the refresh follows every page, so the rail lists every session', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    // Auto-connect's own listing runs at the load; wait it out so the mark
    // counts only the expand's refresh.
    await settled(page, agent);
    const mark = agent.log.mark();
    await conn.expand();
    await settled(page, agent);
    // 14 seeded sessions, five per page: the refresh follows every
    // `nextCursor`, so the whole listing arrives with the expand — the
    // oldest seed sits on the third page and needs no "Show older". The
    // connection-level button is gone: a project is derived from listed
    // rows, so a listing that stopped at a first page could leave an
    // older project with no node in the rail at all.
    expect(agent.log.count('session/list', mark)).toBe(3);
    await expect(conn.section.locator(':scope > button.show-older')).toHaveCount(0);
    for (const label of ['agent-mission-control', 'ui', 'notes']) {
      await conn.project(label).expand();
    }
    await expect(conn.section.locator('a.session-row')).toHaveCount(14);
    await settled(page, agent);
  });

  test('window focus refreshes the rail only when the listing is older than the focus window', async ({
    page,
    agent,
  }) => {
    // The focus window is seconds the suite will not wait out — a slow
    // machine could age the load's own listing past it — so this spec moves
    // the wall clock the app reads: a named browser-API patch, like
    // activity.spec's decay clock. Timers stay real: the transport's
    // timeouts need them.
    await page.addInitScript(`
      const real = Date.now.bind(Date);
      window.__amcClockOffset = 0;
      Date.now = () => real() + (window.__amcClockOffset || 0);
    `);
    await seed(page, agent, { connections: [{ profile: 'v2', expanded: true }] });
    await page.goto('/');
    // Auto-connect's own listing runs at the load; wait it out so the mark
    // counts only what the focus events ask for.
    await settled(page, agent);
    const mark = agent.log.mark();
    // A focus while the listing is fresh: pulling the clock back makes the
    // listing's age negative, so the window can never have passed on a
    // slow machine. Nothing is re-listed.
    await page.evaluate('window.__amcClockOffset = -30000');
    await page.evaluate('window.dispatchEvent(new Event("focus"))');
    await settled(page, agent);
    expect(agent.log.count('session/list', mark)).toBe(0);
    // The same event past the focus window lists again: 14 seeded sessions,
    // five per page.
    await page.evaluate('window.__amcClockOffset = 6000');
    await page.evaluate('window.dispatchEvent(new Event("focus"))');
    await settled(page, agent);
    expect(agent.log.count('session/list', mark)).toBe(3);
    // A collapsed row is not refreshed even when the listing is stale: the
    // clock keeps moving but the count holds.
    const conn = new Rail(page).connection('fake-v2');
    await conn.expandButton.click();
    await page.evaluate('window.__amcClockOffset = 20000');
    await page.evaluate('window.dispatchEvent(new Event("focus"))');
    await settled(page, agent);
    expect(agent.log.count('session/list', mark)).toBe(3);
    await settled(page, agent);
  });

  test('an expanded project previews its ten most recent sessions', async ({ page, agent }) => {
    // A listing that carries a whole project in one answer, the way an
    // agent without paging does: every count the rail states is exact.
    const canned = Array.from({ length: 12 }, (_, i) => ({
      sessionId: `canned-${i + 1}`,
      cwd: '/home/user/many',
      title: `Many ${String(i + 1).padStart(2, '0')}`,
      updatedAt: new Date(Date.now() - (12 - i) * 60_000).toISOString(),
    }));
    agent.faults.respond('session/list', { sessions: canned, nextCursor: null });
    await seed(page, agent);
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await conn.expand();
    const project = conn.project('many');
    await project.expand();
    // Ten rows, newest first, with a reveal that states the whole count.
    await expect(project.rootRows).toHaveCount(10);
    await expect(project.rootRows.first()).toContainText('Many 12');
    await expect(project.showAll).toHaveText('Show all 12 sessions');
    await project.showAll.click();
    await expect(project.rootRows).toHaveCount(12);
    await expect(project.showAll).toHaveCount(0);
    await expect(project.showOlder).toHaveCount(0);
    // The full view is a zoom, not a setting: collapse the project and it
    // reopens at its preview.
    await project.expandButton.click();
    // The collapse must land before `expand()` reads the row's state, or
    // its idempotence guard sees the project still open and skips the
    // reopen.
    await expect(project.rootRows).toHaveCount(0);
    await project.expand();
    await expect(project.rootRows).toHaveCount(10);
    await settled(page, agent);
  });

  test('the open session stays visible outside the preview', async ({ page, agent }) => {
    // Twelve sessions newer than every seed in this project but 'Fix auth
    // bug': the seeded 'Write e2e test for permission prompts' sinks past
    // the preview's ten rows. The connection's refresh ran to the whole
    // listing's end, so the rail holds every row the agent has: the count
    // the reveal states is exact, and no pager is offered over rows the
    // rail already holds.
    agent.addSessions(
      'v2',
      Array.from({ length: 12 }, (_, i) => ({
        cwd: '/home/user/agent-mission-control',
        title: `Newer seed ${String(i + 1).padStart(2, '0')}`,
        minutesAgo: i + 1,
      })),
    );
    await seed(page, agent);
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await conn.expand();
    const project = conn.project('agent-mission-control');
    await project.expand();
    await expect(project.rootRows).toHaveCount(10);
    await expect(project.showAll).toHaveText('Show all 17 sessions');
    await project.showAll.click();
    await expect(project.rootRows).toHaveCount(17);
    // Nothing more to fetch: the refresh already listed everything, so no
    // pager appears in the full view.
    await expect(project.showOlder).toHaveCount(0);
    // Open the oldest seeded session, then collapse the project: the
    // preview returns with the open session's row appended to it.
    await project.sessionRow('Write e2e test for permission prompts').click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await project.expandButton.click();
    // The collapse must land before `expand()` reads the row's state, or
    // its idempotence guard sees the project still open and skips the
    // reopen.
    await expect(project.rootRows).toHaveCount(0);
    await project.expand();
    await expect(project.rootRows).toHaveCount(11);
    const oldest = project.sessionRow('Write e2e test for permission prompts');
    await expect(oldest).toBeVisible();
    await expect(oldest).toHaveAttribute('aria-current', 'page');
    await expect(project.rootRows.nth(10)).toContainText('Write e2e test for permission prompts');
    await settled(page, agent);
  });

  test('a project the rail has fully listed offers no pager', async ({ page, agent }) => {
    // Seven sessions in a project of their own — more than the fake's one
    // page of five, so the project's own listing pages. But the
    // connection's refresh ran to the whole listing's end, so the rail
    // already holds all seven, and the expand's first page brings nothing
    // it has never listed: there is nothing more to fetch, and no button
    // may claim otherwise.
    agent.addSessions(
      'v2',
      Array.from({ length: 7 }, (_, i) => ({
        cwd: '/home/user/paged',
        title: `Paged ${String(i + 1).padStart(2, '0')}`,
        minutesAgo: i + 1,
      })),
    );
    await seed(page, agent);
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await conn.expand();
    const project = conn.project('paged');
    await project.expand();
    await expect(project.rootRows).toHaveCount(7);
    await expect(project.showAll).toHaveCount(0);
    await expect(project.showOlder).toHaveCount(0);
    await settled(page, agent);
  });

  test('a project with unlisted newer sessions offers its pager directly', async ({
    page,
    agent,
  }) => {
    // Three sessions the refresh listed, then — once it has settled —
    // twelve newer ones from another client, which no ACP notification
    // announces. The expand's first page brings five rows the rail has
    // never listed, so the listing has moved, and the pager is honestly
    // offered: more unlisted rows can sit just past that page, and here
    // they do.
    agent.addSessions(
      'v2',
      Array.from({ length: 3 }, (_, i) => ({
        cwd: '/home/user/paged',
        title: `Listed ${String(i + 1).padStart(2, '0')}`,
        minutesAgo: 21 + i,
      })),
    );
    await seed(page, agent);
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await conn.expand();
    await settled(page, agent);
    agent.addSessions(
      'v2',
      Array.from({ length: 12 }, (_, i) => ({
        cwd: '/home/user/paged',
        title: `Unlisted ${String(i + 1).padStart(2, '0')}`,
        minutesAgo: i + 1,
      })),
    );
    const project = conn.project('paged');
    await project.expand();
    // Eight rows — the three listed plus the first page's five unlisted —
    // and they all fit, so no reveal: the pager is the one affordance.
    await expect(project.rootRows).toHaveCount(8);
    await expect(project.showAll).toHaveCount(0);
    await expect(project.showOlder).toBeVisible();
    // Paging crosses the preview's ten rows: the full view it enters keeps
    // every row the page appends listed.
    await project.showOlder.click();
    await expect(project.rootRows).toHaveCount(13);
    await expect(project.showAll).toHaveCount(0);
    // The last page brings the remaining unlisted pair with the three
    // listed rows behind them, and the cursor ends: the pager retires.
    await project.showOlder.click();
    await expect(project.rootRows).toHaveCount(15);
    await expect(project.showOlder).toHaveCount(0);
    await expect(project.showAll).toHaveCount(0);
    await settled(page, agent);
  });

  test('a project with unlisted rows past the first page states no count, and the pager reaches them', async ({
    page,
    agent,
  }) => {
    // Twelve sessions the refresh listed, then — once it has settled — ten
    // newer unlisted ones. The expand's first page brings five of the ten,
    // so the listing has moved and rows the rail has never listed can sit
    // past that page: any count would be a guess, and the reveal states
    // none. The pager, reached through the reveal, fetches the rest.
    agent.addSessions(
      'v2',
      Array.from({ length: 12 }, (_, i) => ({
        cwd: '/home/user/paged',
        title: `Listed ${String(i + 1).padStart(2, '0')}`,
        minutesAgo: 13 + i,
      })),
    );
    await seed(page, agent);
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await conn.expand();
    await settled(page, agent);
    agent.addSessions(
      'v2',
      Array.from({ length: 10 }, (_, i) => ({
        cwd: '/home/user/paged',
        title: `Unlisted ${String(i + 1).padStart(2, '0')}`,
        minutesAgo: i + 1,
      })),
    );
    const project = conn.project('paged');
    await project.expand();
    // Seventeen rows are held, so the preview cuts ten of them — and no
    // count is stated for the rest.
    await expect(project.rootRows).toHaveCount(10);
    await expect(project.showAll).toHaveText('Show all sessions');
    await project.showAll.click();
    await expect(project.rootRows).toHaveCount(17);
    await expect(project.showOlder).toBeVisible();
    // The page past the cursor holds the other five unlisted rows: the
    // pager delivers them, and the full view paging enters keeps them
    // listed.
    await project.showOlder.click();
    await expect(project.rootRows).toHaveCount(22);
    // The listing's remainder is rows the refresh already brought; the
    // pager walks them to the cursor's end and retires.
    await project.showOlder.click();
    await project.showOlder.click();
    await project.showOlder.click();
    await expect(project.rootRows).toHaveCount(22);
    await expect(project.showOlder).toHaveCount(0);
    await expect(project.showAll).toHaveCount(0);
    await settled(page, agent);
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
    await expect(conn.newSessionInButton).toBeVisible();
    await settled(page, agent);
  });

  test('a refresh that fails mid-listing keeps the sessions already listed', async ({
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
    // Register the fault, then refresh: the first page answers, the second
    // fails. The refresh keeps the whole listing it already had instead of
    // being blanked by a partial one.
    agent.faults.error('session/list', { code: -32000, message: 'oracle: page 2 failed' });
    await conn.expandButton.click();
    // The collapse must land before `expand()` reads the row's state, or
    // its idempotence guard sees the connection still open, skips the
    // re-expand — and the refresh the test drives with it.
    await expect(conn.section).toHaveAttribute('aria-expanded', 'false');
    await conn.expand();
    await expect(project.sessions.locator('a.session-row')).toHaveCount(5);
    await settled(page, agent);
  });

  test('a refresh that lists nothing empties the rail, an opened session included', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    // Opening a session is the harshest case: the open keeps a fallback row
    // for it, and the fallback must not survive the agent's own report that
    // the session is gone. The server has lost its sessions, so every
    // `session/list` answers nothing.
    await openSeededSession(page, agent);
    await settled(page, agent);
    agent.faults.respond('session/list', { sessions: [], nextCursor: null });
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.actionsButton.click();
    await menu(page).item('Refresh sessions').click();
    // The empty listing is the agent's answer, not an error: the row stays
    // connected, and no project or session it reported remains.
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await expect(conn.section.locator('div.proj-row')).toHaveCount(0);
    await expect(conn.section.locator('a.session-row')).toHaveCount(0);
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

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test('every folder level keeps its indent in the drawer', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile: 'v2', expanded: true }] });
      await page.goto('/');
      await page.getByRole('button', { name: 'Show sessions' }).tap();
      const conn = new Rail(page).connection('fake-v2');
      await conn.expand();
      const project = conn.project('agent-mission-control');
      await project.expand();
      await conn.project('ui').expand();
      // The drawer fills the screen, but the tree keeps its geometry: a
      // nested row sits eight pixels deeper than the row it sits under,
      // on the phone as in the wide rail — a flattened phone margin once
      // put every project row on one column.
      const folder = (await conn.folderRow('/home/user').boundingBox())!;
      const parent = (await project.node.boundingBox())!;
      const nested = (await conn.project('ui').node.boundingBox())!;
      expect(parent.x - folder.x).toBe(8);
      expect(nested.x - parent.x).toBe(8);
      await settled(page, agent);
    });
  });
});
