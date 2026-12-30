import { test, expect, settled, attachOracles } from '../fixtures';
import { seed } from '../support/seed';
import { menu } from '../pages/menu';
import { LandingPage } from '../pages/landing';
import { Rail } from '../pages/rail';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/**
 * Navigation and tabs: back/forward, session rows as real links, two
 * pages in one context against one agent, the open-in-new-tab actions
 * under the Pages mount, deleting the session in view, and
 * unknown/deleted sessions.
 */
test.describe('navigation and tabs', () => {
  test('browser Back from a new empty session returns home and deletes it when confirmed', async ({
    page,
    agent,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seed(page, agent, { prefs: { deleteEmptySessions: 'ask' } });
    await page.goto('/agent-mission-control/');
    const home = new LandingPage(page);
    const start = home.startIn.filter({ hasText: 'notes' });
    await expect(start).toBeVisible();
    const homeUrl = page.url();
    await start.click();
    await expect(new SessionPage(page).composer.textarea).toBeEditable();

    const confirmations: string[] = [];
    page.on('dialog', (dialog) => {
      confirmations.push(dialog.message());
      void dialog.accept();
    });
    await page.goBack();
    await expect(home.root).toBeVisible();
    await settled(page, agent);

    expect(agent.log.count('session/new')).toBe(1);
    expect(confirmations).toEqual(['Delete this empty session?']);
    expect(agent.log.count('session/delete')).toBe(1);
    await expect(page).toHaveURL(homeUrl);
    await expect(home.recent.filter({ hasText: 'Untitled' })).toHaveCount(0);
  });

  test('back and forward move between open sessions', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const first = await openSeededSession(page, agent, { title: 'Fix auth bug' });
    const session = new SessionPage(page);
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    // A second session in another project. Give it a prompt first: a live
    // turn retitles it (via `session_info_update`), so locate it
    // afterwards by its transcript content, not its mutable title.
    const second = await openSeededSession(page, agent, {
      title: 'Refactor transcript rendering',
    });
    expect(second.cwd).not.toBe(first.cwd);
    await session.composer.send_('seed this session');
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    const transcript = new Transcript(page);
    await expect(transcript.userMessage('seed this session')).toBeVisible();
    // Back to the first session…
    await page.goBack();
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    await expect(
      transcript.userMessage(
        'The auth test started failing after the last merge. Can you find the regression and fix it?',
      ),
    ).toBeVisible();
    // …and forward again: the second session re-opens with its replay.
    await page.goForward();
    await expect(session.crumb(/seed this session|Refactor transcript rendering/)).toBeVisible();
    await expect(transcript.userMessage('seed this session')).toBeVisible();
    await settled(page, agent);
  });

  test('switching sessions never closes one on the agent', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent, { title: 'Fix auth bug' });
    await openSeededSession(page, agent, {
      title: 'Refactor transcript rendering',
    });
    await settled(page, agent);
    // Per ACP, `session/close` stops the session's work; releasing a view
    // must not, so navigation never sends it.
    expect(agent.log.count('session/close')).toBe(0);
    // And back again: the released session is still running, untouched.
    await openSeededSession(page, agent, { title: 'Fix auth bug' });
    await expect(new SessionPage(page).crumb('Fix auth bug')).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/close')).toBe(0);
  });

  test('session rows are real links', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('agent-mission-control');
    await project.expand();
    const row = project.sessionRow('Fix auth bug');
    await expect(row).toHaveAttribute('href', /\/c\/[^/]+\/d\/.+\/s\/.+/);
    // The working directory sits percent-encoded in the path, so a new tab
    // opens the session from the link alone.
    await expect(row).toHaveAttribute('href', /\/d\/%2Fhome%2Fuser%2Fagent-mission-control\/s\//);
    await settled(page, agent);
  });

  test('Pages session links open in new tabs and reload without a 404', async ({
    page,
    agent,
    oracleState,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/agent-mission-control/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('agent-mission-control');
    await project.expand();
    const row = project.sessionRow('Fix auth bug');
    await expect(row).toHaveAttribute('href', /^#\/c\/.+\/d\/%2Fhome%2Fuser%2F.+\/s\/.+/);
    const sessionUrl = await row.evaluate((link: HTMLAnchorElement) => link.href);
    expect(new URL(sessionUrl).pathname).toBe('/agent-mission-control/');

    // The row menu's action.
    await row.hover();
    await project.sessionActions('Fix auth bug').click();
    const rowPopup = page.waitForEvent('popup');
    await menu(page).item('Open in new tab').click();
    const rowTab = await rowPopup;
    attachOracles(rowTab, agent, oracleState);
    await expect(rowTab).toHaveURL(sessionUrl);
    await expect(new SessionPage(rowTab).crumb('Fix auth bug')).toBeVisible();
    // Closing the tab closes its own socket to the agent.
    allow.socketClose();
    await rowTab.close();

    // The open session's header menu opens the same URL.
    await row.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await session.actionsButton.click();
    const headerPopup = page.waitForEvent('popup');
    await menu(page).item('Open in new tab').click();
    const headerTab = await headerPopup;
    attachOracles(headerTab, agent, oracleState);
    await expect(headerTab).toHaveURL(sessionUrl);
    await expect(new SessionPage(headerTab).crumb('Fix auth bug')).toBeVisible();
    await headerTab.close();

    expect((await page.reload())?.status()).toBe(200);
    await expect(session.crumb('Fix auth bug')).toBeVisible();

    // An existing path-based bookmark hits the Pages fallback once, then
    // the app replaces its URL so subsequent loads use the directory index.
    const legacyUrl = sessionUrl.replace('/#/', '/');
    expect((await page.goto(legacyUrl))?.status()).toBe(404);
    await expect(page).toHaveURL(sessionUrl);
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    expect((await page.reload())?.status()).toBe(200);
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    await settled(page, agent);
  });

  test('two pages in one context show consistent state against one agent', async ({
    page,
    context,
    agent,
    oracleState,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const opened = await openSeededSession(page, agent);
    // A second page in the same context connects its own socket and opens
    // the same session: one agent per socket means both pages see
    // the same turns live. Its oracles attach here: the fixtures watch
    // the fixture's own page. Closing it at the end closes its socket.
    const page2 = await context.newPage();
    attachOracles(page2, agent, oracleState);
    allow.socketClose();
    await page2.goto(
      `/c/${opened.connectionId}/d/${encodeURIComponent(opened.cwd)}/s/${opened.sessionId}`,
    );
    const session2 = new SessionPage(page2);
    await session2.composer.textarea.waitFor({ state: 'visible' });
    const transcript2 = new Transcript(page2);
    await expect(
      transcript2.userMessage(
        'The auth test started failing after the last merge. Can you find the regression and fix it?',
      ),
    ).toBeVisible();

    // A turn started in page 1 streams into page 2 as well.
    const session1 = new SessionPage(page);
    await session1.composer.send_('hello from page one');
    await session1.permission.option('Allow once').click();
    await expect(transcript2.userMessage('hello from page one')).toBeVisible();
    await expect(session2.composer.send).toBeVisible();
    await settled(page, agent);
    await page2.close();
  });

  test('a direct open of an unknown session id shows an error pane, and no row survives it', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    const session = new SessionPage(page);
    // The URL addresses a session the agent does not know: the resume
    // itself rejects it.
    await page.goto(
      `/c/c-e2e-1/d/${encodeURIComponent('/home/user/agent-mission-control')}/s/sess_does_not_exist`,
    );
    await expect(session.errorTitle).toContainText('Session not found on this agent');
    await expect(session.retryButton).toBeVisible();
    // The open kept a fallback row for the id — the agent had never listed
    // it — and the not-found retires it: expanding the connection shows no
    // trace of a session the agent says is gone.
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await expect(conn.section.locator('a.session-row[href*="sess_does_not_exist"]')).toHaveCount(0);
    await settled(page, agent);
  });

  test('a session the agent deleted fails to reopen after a reload', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const opened = await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    agent.deleteSession(opened.sessionId);
    // The reload closes the app's socket before the new page reconnects.
    allow.socketClose();
    await page.reload();
    // The URL carries the session's address, so the reload goes straight to
    // a resume — which fails: the agent no longer knows the session.
    await expect(session.errorTitle).toContainText(/Session not found|Could not open the session/);
    await settled(page, agent);
  });

  test('deleting the open session from its header returns the view home', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent, { title: 'Fix auth bug' });
    const session = new SessionPage(page);
    page.once('dialog', (dialog) => void dialog.accept());
    await session.actionsButton.click();
    await menu(page).item('Delete session').click();
    await expect(page).toHaveURL('/');
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(1);
    await expect(new Rail(page).connection('fake-v2').sessionRow('Fix auth bug')).toHaveCount(0);
    // The store dropped the session too, not just the route: going back to
    // its address is told it is gone, not shown the stale transcript as if
    // the session lived.
    await page.goBack();
    await expect(session.errorTitle).toContainText('Session not found on this agent');
    await settled(page, agent);
  });

  test('deleting the open session from the rail returns the view home', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent, { title: 'Fix auth bug' });
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    const project = conn.project('agent-mission-control');
    const row = project.sessionRow('Fix auth bug');
    page.once('dialog', (dialog) => void dialog.accept());
    await row.hover();
    await project.sessionActions('Fix auth bug').click();
    await menu(page).item('Delete').click();
    await expect(page).toHaveURL('/');
    await expect(row).toHaveCount(0);
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(1);
  });

  test('deleting a session the tab is not viewing leaves the view alone', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const opened = await openSeededSession(page, agent, { title: 'Fix auth bug' });
    // Another project's session, deleted from the rail while the tab shows
    // a different one. `openSeededSession` expands only the project of
    // the session it opens, so this one's project opens here.
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    const other = conn.project('ui');
    await other.expand();
    const row = other.sessionRow('Refactor transcript rendering');
    page.once('dialog', (dialog) => void dialog.accept());
    await row.hover();
    await other.sessionActions('Refactor transcript rendering').click();
    await menu(page).item('Delete').click();
    await expect(row).toHaveCount(0);
    // The view stays where it was: only the deleted session's own view
    // follows it.
    const session = new SessionPage(page);
    await expect(page).toHaveURL(new RegExp(`/s/${opened.sessionId}$`));
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    await expect(session.composer.textarea).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(1);
  });

  test('a deep link opens the session from its URL alone, without a list lookup', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    // The refresh follows every `nextCursor`, so the oldest seed — third
    // page — is listed with the expand. Expand the projects to see its row,
    // then take its link — the full address, cwd encoded in the path.
    for (const label of ['agent-mission-control', 'ui', 'notes']) {
      await conn.project(label).expand();
    }
    const row = conn.section.locator('a.session-row').filter({ hasText: 'Audit colour contrast' });
    await expect(row).toBeVisible();
    const href = (await row.getAttribute('href')) ?? '';
    // The address is the path alone: the cwd sits encoded in it, no query.
    expect(new URL(href, 'http://e2e').search).toBe('');

    allow.socketClose();
    const mark = agent.log.mark();
    await page.goto(href);
    const session = new SessionPage(page);
    await expect(session.crumb('Audit colour contrast')).toBeVisible();
    await settled(page, agent);
    // The URL alone addressed a session the first list page does not carry:
    // one resume, and no lookup — every `session/list` after the navigation
    // is the connection's own refresh (cursors and all) or a project load.
    expect(agent.log.count('session/resume', mark)).toBe(1);
  });
});
