import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { SessionPage } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import { menu } from '../pages/menu';

/**
 * Forking: `session/fork` copies a session's history into a new one — at a
 * cursor the agent announces (the unstable session-cursors RFD that codex-acp
 * speaks), or at the agent's chosen point without one. Row actions come from
 * cursors, which only a v2 agent sends; the header's "Fork session" needs
 * only the capability, so it is the one action a v1 agent offers. Covered:
 * the happy paths for both, the edit-a-message fork that seeds the copy's
 * draft, the degraded path (capability patched away), and a refused fork.
 */

const PROMPT =
  'The auth test started failing after the last merge. Can you find the regression and fix it?';

/** The last `session/fork` request the agent saw, or null. */
function lastFork(agent: {
  log: { entries(): { dir: string; method: string | null; params?: unknown }[] };
}) {
  return agent.log
    .entries()
    .filter((e) => e.dir === 'in' && e.method === 'session/fork')
    .at(-1);
}

test.describe('fork (v2, cursors)', () => {
  test('replayed cursors render nothing and offer fork actions where they anchor', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v2' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v2' });

    // The update that once showed as an "unrecognized update" chip is now
    // position metadata: nothing generic is rendered for it.
    await expect(page.locator('app-unknown-entity')).toHaveCount(0);

    // The end cursor anchors after the agent's reply; the prompt's cursor
    // anchors before it (the edit position). The actions sit in the entity's
    // wrapper — a sibling of the entity component — and are in the DOM
    // whether or not the pointer is over the row.
    const reply = page.locator('.entity:has(app-message-entity .msg.agent)').first();
    await expect(reply.getByRole('button', { name: 'Fork from here' })).toBeAttached();
    const prompt = page.locator('.entity:has(app-message-entity .msg.user)').first();
    await expect(prompt.getByRole('button', { name: 'Edit message' })).toBeAttached();
    await expect(prompt.getByRole('button', { name: 'Fork from here' })).toHaveCount(0);
  });

  test('fork from here copies the conversation through the anchored entity', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v2' }] });
    await page.goto('/');
    const opened = await openSeededSession(page, agent, { profile: 'v2' });
    const sourceUrl = page.url();

    // Reveal the row's hover actions the way a user does, then click one.
    const reply = page.locator('.entity:has(app-message-entity .msg.agent)').first();
    await reply.hover();
    await reply.getByRole('button', { name: 'Fork from here' }).click();
    await settled(page, agent);

    // A new session's route, with the copied turn replayed into it.
    expect(page.url()).not.toBe(sourceUrl);
    await expect(page.locator('app-message-entity .msg.user')).toContainText(PROMPT);
    await expect(page.locator('app-message-entity .msg.agent')).toContainText('auth test is fixed');

    // One fork, at the end cursor the replay announced.
    expect(agent.log.count('session/fork')).toBe(1);
    const fork = lastFork(agent);
    expect(fork?.params).toMatchObject({ sessionId: opened.sessionId });
    expect((fork?.params as { cursorId?: string })?.cursorId ?? '').toMatch(/^cur_after_/);

    // The source session is untouched: its own row keeps its history.
    const session = new SessionPage(page);
    await expect(session.composer.textarea).toBeEnabled();
  });

  test('edit message forks before the prompt and seeds the copy with its text', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v2' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v2' });

    // Reveal the row's hover actions the way a user does, then click one.
    const prompt = page.locator('.entity:has(app-message-entity .msg.user)').first();
    await prompt.hover();
    await prompt.getByRole('button', { name: 'Edit message' }).click();
    await settled(page, agent);

    // The copy cut before the message being edited: an empty transcript.
    await expect(page.locator('.empty')).toContainText('No messages yet');
    // The fork carried the position's cursor id.
    expect((lastFork(agent)?.params as { cursorId?: string })?.cursorId ?? '').toMatch(
      /^cur_before_/,
    );

    // The draft opens with the original words, ready for the replacement.
    const session = new SessionPage(page);
    await expect(session.composer.textarea).toHaveValue(PROMPT);
  });

  test('the header forks without a cursor, at the agent-chosen point', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v2' }] });
    await page.goto('/');
    const opened = await openSeededSession(page, agent, { profile: 'v2' });
    const sourceUrl = page.url();

    const session = new SessionPage(page);
    await session.actionsButton.click();
    await menu(page).item('Fork session').click();
    await settled(page, agent);

    expect(page.url()).not.toBe(sourceUrl);
    await expect(page.locator('app-message-entity .msg.user')).toContainText(PROMPT);
    expect(agent.log.count('session/fork')).toBe(1);
    expect(lastFork(agent)?.params).toMatchObject({
      sessionId: opened.sessionId,
      cursorId: null,
    });
  });
});

test.describe('fork degraded and refused', () => {
  test('no fork capability: no actions, the menu item explains itself', async ({ page, agent }) => {
    // The agent still announces cursors; without the capability nothing acts
    // on them.
    agent.capabilities('v2', { fork: false });
    await seed(page, agent, { connections: [{ profile: 'v2' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v2' });

    await expect(page.locator('app-fork-actions')).toHaveCount(0);
    const session = new SessionPage(page);
    await session.actionsButton.click();
    await expect(menu(page).item('Fork session')).toBeDisabled();
    await expect(menu(page).item('Fork session')).toContainText('not supported');
  });

  test('a refused fork shows the error and stays put', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v2' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v2' });
    const sourceUrl = page.url();
    agent.faults.error('session/fork', { code: -32602, message: 'Session cannot be forked' });

    const session = new SessionPage(page);
    await session.actionsButton.click();
    await menu(page).item('Fork session').click();

    await expect(page.locator('app-session-header .inline-error')).toContainText(
      'Session cannot be forked',
    );
    expect(page.url()).toBe(sourceUrl);
    await settled(page, agent);
  });
});

test.describe('fork (v1, no cursors)', () => {
  test('the menu forks at the agent-chosen point; no row actions exist', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    await page.goto('/');
    const opened = await openSeededSession(page, agent, { profile: 'v1' });
    const sourceUrl = page.url();

    // v1 clients never opt into cursors, so no row ever carries an action.
    await expect(page.locator('app-fork-actions')).toHaveCount(0);

    const session = new SessionPage(page);
    await session.actionsButton.click();
    await menu(page).item('Fork session').click();
    await settled(page, agent);

    // The copy replays over `session/load`, the v1 way.
    expect(page.url()).not.toBe(sourceUrl);
    await expect(page.locator('app-message-entity .msg.user')).toContainText(PROMPT);
    expect(lastFork(agent)?.params).toMatchObject({ sessionId: opened.sessionId });
  });
});
