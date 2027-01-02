import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { AddProjectDialog } from '../pages/add-project';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import type { Profile } from '../fake-agent/wire';

const locationNotFound = {
  code: -32603,
  message: 'Internal error: Internal service failure',
  data: { errorName: 'LocationNotFoundError' },
};

/**
 * Opening a session: rail click, deep link, a new session from the rail
 * or the session header's +, the expected RPC set, and the failure paths.
 */
test.describe('opening a session', () => {
  test('clicking a rail row replays the session', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const transcript = new Transcript(page);
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    await expect(
      transcript.userMessage(
        'The auth test started failing after the last merge. Can you find the regression and fix it?',
      ),
    ).toBeVisible();
    await expect(transcript.agentMessage(/auth test is fixed/)).toBeVisible();
    await settled(page, agent);
  });

  test('the session header uses the listed title when resume omits it', async ({ page, agent }) => {
    await seed(page, agent);
    agent.faults.respond('session/resume', {});
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await expect(session.composer.textarea).toBeEnabled();
    await settled(page, agent);
    await expect(session.crumb('Fix auth bug')).toBeVisible();
  });

  test('a deep link opens the session with exactly the expected RPCs', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    // Open the session once through the rail so the rail's expansion state
    // (connection and project expanded) is persisted: the deep-linked load
    // then needs no project discovery round trips.
    await openSeededSession(page, agent);
    const url = await page.evaluate(() => location.href);
    // The deep-linked load is a fresh navigation: the app closes the socket
    // of the page being replaced.
    allow.socketClose();
    const mark = agent.log.mark();
    await page.goto(url);
    const transcript = new Transcript(page);
    await expect(
      transcript.userMessage(
        'The auth test started failing after the last merge. Can you find the regression and fix it?',
      ),
    ).toBeVisible();
    await settled(page, agent);
    // The expected RPC set for a deep-linked load: one initialize
    // (auto-connect), the auto-connect session/list refresh — 14 seeded
    // sessions at five per page, so three `nextCursor` pages followed to
    // the end — and the resume with replay. Nothing else: the rail expansion
    // is persisted and restored, so the rail's expand-the-path effect fires
    // no extra refresh.
    expect(agent.log.count('initialize', mark)).toBe(1);
    expect(agent.log.count('session/list', mark)).toBe(3);
    expect(agent.log.count('session/resume', mark)).toBe(1);
    expect(agent.log.count('session/new', mark)).toBe(0);
    expect(agent.log.count('session/load', mark)).toBe(0);
    expect(agent.log.count('session/prompt', mark)).toBe(0);
  });

  test('a deep link into a collapsed rail reveals the session path', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    // Learn the session's URL through the rail, then hide the path again:
    // the deep-linked load below starts with the rail collapsed —
    // and the collapses must first of all stick.
    await openSeededSession(page, agent);
    const url = await page.evaluate(() => location.href);
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    const project = conn.project('agent-mission-control');
    await project.expandButton.click();
    await expect(project.sessionRow('Fix auth bug')).toBeHidden();
    await conn.expandButton.click();
    await expect(conn.section).toHaveAttribute('aria-expanded', 'false');
    // A deep link is a fresh navigation: the replaced page's socket closes.
    allow.socketClose();
    await page.goto(url);
    const session = new SessionPage(page);
    await expect(session.composer.textarea).toBeVisible();
    // Opening the session expanded the path to it — without the
    // reveal, the rail would still be collapsed after the reload.
    await expect(conn.section).toHaveAttribute('aria-expanded', 'true');
    await expect(conn.project('agent-mission-control').sessionRow('Fix auth bug')).toBeVisible();
    await settled(page, agent);
  });

  test('a reload replays the open session again', async ({ page, agent, allow }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    // A reload closes the app's socket before the new page reconnects.
    allow.socketClose();
    await page.reload();
    const transcript = new Transcript(page);
    await expect(
      transcript.userMessage(
        'The auth test started failing after the last merge. Can you find the regression and fix it?',
      ),
    ).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/resume')).toBe(2);
  });

  test('a new v2 session can take its first prompt without resuming', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('notes');
    await expect(project.expandButton).toHaveAttribute('aria-expanded', 'false');
    const mark = agent.log.mark();
    await project.newSessionLink.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await expect(session.composer.textarea).toBeEnabled();
    // The new session appears in the rail under its project, as the open
    // (active) row.
    await expect(project.sessions.locator('a.session-row.active')).toContainText('Untitled');
    await settled(page, agent);
    expect(agent.log.count('session/new', mark)).toBe(1);
    expect(agent.log.count('session/resume', mark)).toBe(0);

    await session.composer.send_('the first prompt');
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
    const prompt = agent.log.entries().find((entry) => entry.method === 'session/prompt');
    expect(prompt?.params).toMatchObject({ idempotencyKey: expect.any(String) });
    expect(agent.log.count('session/resume', mark)).toBe(0);

    allow.socketClose();
    await page.reload();
    await expect(new Transcript(page).userMessage('the first prompt')).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/resume', mark)).toBe(1);
  });

  test("the header's + starts the next session in the open session's project", async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const open = await openSeededSession(page, agent, { title: 'Fix auth bug' });
    const session = new SessionPage(page);
    // A real link, so a middle-click's new tab is the browser's to open —
    // and it is addressed to this project: the open session's own
    // connection and cwd, on the one route that creates a session.
    await expect(session.newSessionLink).toHaveAttribute(
      'href',
      `/c/${open.connectionId}/d/${encodeURIComponent(open.cwd)}/new`,
    );
    const mark = agent.log.mark();
    await session.newSessionLink.click();
    await expect(session.crumb('Untitled')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/d/${encodeURIComponent(open.cwd)}/s/`));
    // The rail shows the new session as the open row under the same project.
    const rail = new Rail(page);
    const conn = rail.connection(open.connectionName);
    await conn.expand();
    const project = conn.project(open.cwd.split('/').filter(Boolean).pop() ?? '');
    await project.expand();
    await expect(project.sessions.locator('a.session-row.active')).toContainText('Untitled');
    await settled(page, agent);
    expect(agent.log.count('session/new', mark)).toBe(1);
  });

  test('v1-minimal: a locally created session does not reopen after navigating away', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1-minimal' }] });
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v1-minimal');
    await conn.expand();
    const project = conn.project('notes');
    await project.expand();
    await project.newSessionLink.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    const href = await page.evaluate(() => location.href);
    // Leave and come back: the session cannot be reopened — no replay
    // request is even attempted, and the pane explains why. Both navigations
    // close the page's socket first.
    allow.socketClose();
    await page.goto('/');
    const mark = agent.log.mark();
    await page.goto(href);
    await expect(session.errorTitle).toContainText('cannot reopen sessions');
    await settled(page, agent);
    expect(agent.log.count('session/load', mark)).toBe(0);
    expect(agent.log.count('session/resume', mark)).toBe(0);
  });

  test('a failing session/load surfaces an error pane with a retry', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    agent.faults.error('session/load', { code: -32002, message: 'oracle: session gone' });
    await page.goto('/');
    await openSeededSession(page, agent, {
      profile: 'v1',
      connectionName: 'fake-v1',
      expectError: true,
    });
    const session = new SessionPage(page);
    await expect(session.errorTitle).toContainText('Session not found on this agent');
    await expect(session.retryButton).toBeVisible();
  });

  test('a failed open deletes nothing on leave, and the session returns', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    // The open fails the way a broken agent fails — an internal error, not a
    // not-found: the session exists; the answer does not arrive.
    agent.faults.error(
      'session/resume',
      { code: -32603, message: 'oracle: the model catalog is empty' },
      { once: true },
    );
    await openSeededSession(page, agent, { expectError: true });
    const session = new SessionPage(page);
    await expect(session.errorTitle).toContainText('Could not open the session');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    const row = conn.project('agent-mission-control').sessionRow('Fix auth bug');
    // Leave to another session. The empty model the failure left behind must
    // not read as an empty session: a release that trusted it would delete
    // real history on the agent behind the user's back.
    await openSeededSession(page, agent, { title: 'Refactor transcript rendering' });
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(0);
    // The session was never gone: its row still opens it, and it loads — the
    // fault was once.
    await expect(row).toBeVisible();
    await row.click();
    const transcript = new Transcript(page);
    await expect(
      transcript.userMessage(
        'The auth test started failing after the last merge. Can you find the regression and fix it?',
      ),
    ).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(0);
  });

  test('Retry re-opens the session whose open failed', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    agent.faults.error(
      'session/resume',
      { code: -32603, message: 'oracle: the model catalog is empty' },
      { once: true },
    );
    await openSeededSession(page, agent, { expectError: true });
    const session = new SessionPage(page);
    await expect(session.errorTitle).toContainText('Could not open the session');
    // The fault was once: the retry re-opens the session for real, and the
    // re-open's release deletes nothing on the way.
    await session.retryButton.click();
    const transcript = new Transcript(page);
    await expect(
      transcript.userMessage(
        'The auth test started failing after the last merge. Can you find the regression and fix it?',
      ),
    ).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(0);
  });

  test('the new-session dialog shows the agent error detail and allows correction', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const conn = new Rail(page).connection('fake-v2');
    await conn.expand();
    await conn.newSessionInButton.click();
    agent.faults.error('session/new', locationNotFound, { once: true });

    const cwd = '/home/user/missing';
    const dialog = new AddProjectDialog(page);
    await dialog.fill(cwd);
    await dialog.create.click();
    await expect(dialog.error).toHaveText(
      '-32603 Internal error: Internal service failure — LocationNotFoundError',
    );

    await dialog.fill('/home/user/agent-mission-control');
    await dialog.create.click();
    await expect(new SessionPage(page).composer.textarea).toBeVisible();
  });

  test('the new-session route shows the agent error detail', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    agent.faults.error(
      'session/new',
      { code: -32002, message: 'Resource not found', data: 'The workspace was removed.' },
      { once: true },
    );

    const cwd = '/home/user/missing';
    await page.goto(`/c/c-e2e-1/d/${encodeURIComponent(cwd)}/new`);
    const error = page.getByRole('alert').filter({ hasText: 'Could not create the session' });
    await expect(error).toContainText('-32002 Resource not found — The workspace was removed.');
    await expect(page.getByText('Creating session…')).toHaveCount(0);
  });

  test('a dropped session/new response surfaces in the new-session dialog', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    await conn.newSessionInButton.click();
    // The side effect happens (the session exists on the agent) but the
    // answer is lost: the 30 s create timeout surfaces in the dialog,
    // waited out in real time.
    agent.faults.dropResponse('session/new', { once: true });
    const dialog = new AddProjectDialog(page);
    await dialog.fill('/home/user/oracle/dropped');
    await dialog.create.click();
    await expect(dialog.creating).toBeVisible();
    await expect(dialog.error).toContainText('session/new', { timeout: 40_000 });
    // The fault was once: a retry creates the session and navigates to it.
    await dialog.fill('/home/user/oracle/dropped');
    await dialog.create.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await settled(page, agent);
    expect(agent.log.count('session/new')).toBe(2);
  });

  test('a socket dropped during replay reconnects and re-replays', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    agent.faults.dropSockets({ onMethod: 'session/load' });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v1', connectionName: 'fake-v1' });
    await expect(new Rail(page).connection('fake-v1').row).toHaveAttribute(
      'title',
      /reconnecting/i,
    );
    // The reconnect backoff is jittered: real time, bounded by the
    // row turning back to Connected.
    const rail = new Rail(page);
    await expect(rail.connection('fake-v1').row).toHaveAttribute('title', /Connected/, {
      timeout: 20_000,
    });
    const transcript = new Transcript(page);
    await expect(
      transcript.userMessage(
        'The auth test started failing after the last merge. Can you find the regression and fix it?',
      ),
    ).toBeVisible();
    await settled(page, agent);
  });

  test('reconnecting leaves the rail, transcript, and editable draft in place', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const conn = new Rail(page).connection('fake-v2');
    const row = conn.project('agent-mission-control').sessionRow('Fix auth bug');
    const answer = new Transcript(page).agentMessage(/auth test is fixed/);
    await expect(answer).toBeVisible();
    await settled(page, agent);
    const answerNode = await answer.elementHandle();
    const railNode = await row.elementHandle();
    const lists = agent.log.count('session/list');

    agent.faults.delay('session/resume', 4_000, { once: true });
    agent.faults.dropSockets('now');
    await expect(conn.row).toHaveAttribute('title', /reconnecting/i);
    await expect(conn.row).toHaveAttribute('title', /Connected/);
    await expect(answer).toBeVisible();
    await expect(session.composer.textarea).toBeEditable();
    await session.composer.textarea.fill('draft while reconnecting');
    await expect(session.composer.send).toBeDisabled();
    await session.composer.textarea.press('Control+Enter');
    await expect(session.composer.textarea).toHaveValue('draft while reconnecting');

    await expect(session.composer.send).toBeEnabled();
    await expect(answer).toBeVisible();
    expect(await answerNode?.evaluate((node) => node.isConnected)).toBe(true);
    expect(await railNode?.evaluate((node) => node.isConnected)).toBe(true);
    await expect(session.composer.sendErrorBadge).toHaveCount(0);
    await settled(page, agent);
    expect(agent.log.count('session/prompt')).toBe(0);
    expect(agent.log.count('session/list')).toBe(lists);
  });

  test('a failed reconnect replay leaves the old transcript visible with Retry', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const answer = new Transcript(page).agentMessage(/auth test is fixed/);
    await expect(answer).toBeVisible();

    agent.faults.error(
      'session/resume',
      { code: -32603, message: 'Session temporarily unavailable' },
      { once: true },
    );
    agent.faults.dropSockets('now');
    await expect(page.getByRole('alert')).toContainText('Session temporarily unavailable');
    await expect(answer).toBeVisible();
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await retry.click();
    await expect(retry).toBeHidden();
    await expect(answer).toBeVisible();
    await session.composer.textarea.fill('draft after retry');
    await expect(session.composer.send).toBeEnabled();
    await settled(page, agent);
  });

  test('leaving a session whose open is still in flight deletes nothing', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const transcript = new Transcript(page);
    await expect(transcript.agentMessage(/auth test is fixed/)).toBeVisible();
    await settled(page, agent);

    // The reload re-opens the session from its URL, and the delayed resume
    // keeps that open in flight: the model is empty because nothing has
    // arrived, not because the agent reported an empty session. Leaving in
    // that window must not read the empty model as the session's — a
    // release that trusted it would delete real history on the agent
    // behind the user's back.
    agent.faults.delay('session/resume', 4_000, { once: true });
    allow.socketClose();
    await page.reload();
    await openSeededSession(page, agent, { title: 'Refactor transcript rendering' });
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(0);

    // The session was never gone: its row still opens it, transcript and all.
    await openSeededSession(page, agent, { title: 'Fix auth bug' });
    await expect(transcript.agentMessage(/auth test is fixed/)).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(0);
  });
});

for (const profile of ['v2', 'v1'] satisfies Profile[]) {
  test.describe(`reopening a session (${profile})`, () => {
    test('a reopened session has the same entity keys', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const transcript = new Transcript(page);
      const keys = async () => {
        await expect(transcript.agentMessage(/auth test is fixed/)).toBeVisible();
        return page
          .locator('.transcript-inner [data-key]')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-key')));
      };
      await openSeededSession(page, agent, { profile });
      const first = await keys();
      expect(first.length).toBeGreaterThan(2);

      // Another session on the same connection, then back: the replay is
      // the same history, so its entities must carry the same keys, or a
      // reader's position in it cannot be restored.
      await openSeededSession(page, agent, { profile, title: 'Refactor transcript rendering' });
      await expect(transcript.userMessage(/Split the transcript renderer/)).toBeVisible();
      await openSeededSession(page, agent, { profile });
      expect(await keys()).toEqual(first);
      await settled(page, agent);
    });
  });
}
