import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { SessionPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import { menu } from '../pages/menu';

/**
 * Renaming a session: the header's title crumb becomes an inline
 * editor when the agent advertises `session/set_title`. The agent persists
 * the title and its answer — possibly normalized — is what the crumb and the
 * rail display. Escape and empty edits send nothing; a failure reverts the
 * crumb to the agent's last report and says why inline.
 */
test.describe('renaming a session', () => {
  test('editing the title crumb renames the session in the crumb and the rail', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const project = new Rail(page).connection('fake-v2').project('agent-mission-control');

    // The crumb is a real button: the keyboard reaches it too.
    await session.renameButton.focus();
    await page.keyboard.press('Enter');
    await expect(session.titleInput).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(session.titleInput).toHaveCount(0);

    await session.renameButton.click();
    // The editor starts from the title the agent last reported.
    await expect(session.titleInput).toHaveValue('Fix auth bug');
    await session.titleInput.fill('Investigate OAuth timeout');
    const mark = agent.log.mark();
    await session.titleInput.press('Enter');

    await expect(session.crumb('Investigate OAuth timeout')).toBeVisible();
    await expect(project.sessionRow('Investigate OAuth timeout')).toBeVisible();
    await expect(project.sessionRow('Fix auth bug')).toHaveCount(0);
    await settled(page, agent);
    expect(agent.log.count('session/set_title', mark)).toBe(1);
  });

  test('the title the agent persisted, normalized, is what gets displayed', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const project = new Rail(page).connection('fake-v2').project('agent-mission-control');

    await session.renameButton.click();
    // Real agents normalize the title (whitespace collapsed here); the UI
    // displays the stored form, not the one the user typed.
    await session.titleInput.fill('  Investigate   OAuth timeout  ');
    await session.titleInput.press('Enter');

    await expect(session.crumb('Investigate OAuth timeout')).toBeVisible();
    await expect(project.sessionRow('Investigate OAuth timeout')).toBeVisible();
    await settled(page, agent);
  });

  test('a renamed session keeps its title across a reload', async ({ page, agent, allow }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    await session.renameButton.click();
    await session.titleInput.fill('Investigate OAuth timeout');
    await session.titleInput.press('Enter');
    await expect(session.crumb('Investigate OAuth timeout')).toBeVisible();
    await settled(page, agent);

    // A reload closes the app's socket and replays from the agent: the
    // persisted title survives the round trip — the agent is the source of
    // truth, the rename was not just client state.
    allow.socketClose();
    await page.reload();
    await expect(session.crumb('Investigate OAuth timeout')).toBeVisible();
    const project = new Rail(page).connection('fake-v2').project('agent-mission-control');
    await expect(project.sessionRow('Investigate OAuth timeout')).toBeVisible();
    await settled(page, agent);
  });

  test('escape and empty edits send nothing', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    const mark = agent.log.mark();

    await session.renameButton.click();
    await session.titleInput.fill('Half-typed thought');
    await session.titleInput.press('Escape');
    await expect(session.titleInput).toHaveCount(0);
    await expect(session.crumb('Fix auth bug')).toBeVisible();

    // An emptied title cancels too: ACP has no way to clear a title.
    await session.renameButton.click();
    await session.titleInput.fill('');
    await session.titleInput.press('Enter');
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/set_title', mark)).toBe(0);
  });

  test('a fresh session can be named from untitled', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('notes');
    await project.expand();
    await project.newSessionLink.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await expect(session.crumb('Untitled')).toBeVisible();

    await session.renameButton.click();
    await expect(session.titleInput).toHaveValue('');
    await session.titleInput.fill('Notes scratchpad');
    await session.titleInput.press('Enter');
    await expect(session.crumb('Notes scratchpad')).toBeVisible();
    await expect(project.sessionRow('Notes scratchpad')).toBeVisible();
    await settled(page, agent);
  });

  test('v1: the overflow menu renames, and blur commits', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v1', connectionName: 'fake-v1' });
    const session = new SessionPage(page);
    const project = new Rail(page).connection('fake-v1').project('agent-mission-control');

    // The menu entry opens the same inline editor (the discoverable path,
    // gated by the capability like delete).
    await session.actionsButton.click();
    const mark = agent.log.mark();
    await menu(page).item('Rename session').click();
    await expect(session.titleInput).toBeVisible();
    await session.titleInput.fill('Investigate OAuth timeout');
    // Tab moves focus out of the editor: the edit commits on blur.
    await session.titleInput.press('Tab');
    await expect(session.crumb('Investigate OAuth timeout')).toBeVisible();
    await expect(project.sessionRow('Investigate OAuth timeout')).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/set_title', mark)).toBe(1);
  });

  test('without the title capability there is no rename affordance', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    // The patch applies at the next initialize: reload to reconnect.
    agent.capabilities('v2', { setTitle: false });
    allow.socketClose();
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);

    await expect(session.crumb('Fix auth bug')).toBeVisible();
    // The crumb is plain text: no rename affordance appears.
    await expect(session.renameButton).toHaveCount(0);
    // The overflow menu keeps its entry, disabled with a hint.
    await session.actionsButton.click();
    await expect(menu(page).item('Rename session')).toBeDisabled();
    await expect(menu(page).item('Rename session')).toContainText('not supported');
    await page.keyboard.press('Escape');
    await settled(page, agent);
    expect(agent.log.count('session/set_title')).toBe(0);
  });

  test('a failing session/set_title reverts the crumb and shows the error inline', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
    const session = new SessionPage(page);
    agent.faults.error('session/set_title', {
      code: 0,
      message: 'oracle: this session is archived',
    });

    await session.renameButton.click();
    await session.titleInput.fill('Investigate OAuth timeout');
    const mark = agent.log.mark();
    await session.titleInput.press('Enter');

    // Nothing was applied optimistically: the title stays as the agent last
    // reported it, and the failure is shown next to the crumbs.
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    await expect(session.renameError).toContainText('archived');
    await expect(session.titleInput).toHaveCount(0);
    await settled(page, agent);
    expect(agent.log.count('session/set_title', mark)).toBe(1);
  });
});
