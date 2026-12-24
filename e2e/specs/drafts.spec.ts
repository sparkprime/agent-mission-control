import { test, expect, settled, attachOracles } from '../fixtures';
import type { Page } from '@playwright/test';
import type { FakeAgentServer } from '../fake-agent/server';
import { seed } from '../support/seed';
import { Rail, type RailProject } from '../pages/rail';
import { SessionPage } from '../pages/session';
import { BrowsePage } from '../pages/browse';
import { menu } from '../pages/menu';

/** A 1×1 PNG: the smallest image the picker accepts. */
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * Unsent drafts: the composer's text is the browser's to keep — ACP holds a
 * session's words only once they are sent — so it is stored in the shared
 * document and survives the reload, the other tabs and the leave that once
 * deleted its session out from under it. The queued images stay in the tab's
 * memory, and the unload asks before dropping them. Cleanup: the send that
 * makes the draft a message, a delete from the rail or the session's own
 * header, and a session the agent no longer has.
 */
test.describe('drafts', () => {
  test('leaving with a draft keeps the session, and asks nothing', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('notes');
    await project.newSessionLink.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await session.composer.type('half a thought to finish later');

    // Any dialog is a failure: a kept draft is not a lost one, so nothing
    // has anything to ask about.
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });

    // Leave via the rail to a seeded session.
    const seeded = conn.project('agent-mission-control');
    await seeded.expand();
    await seeded.sessionRow('Fix auth bug').click();
    await expect(session.composer.textarea).toHaveValue('');
    // The never-prompted session was not deleted behind the draft: its row
    // stays, and with it the way back.
    await expect(project.sessionRow('Untitled')).toBeVisible();
    await project.sessionRow('Untitled').click();
    await expect(session.composer.textarea).toHaveValue('half a thought to finish later');
    await settled(page, agent);
    expect(dialogs).toHaveLength(0);
    expect(agent.log.count('session/delete')).toBe(0);
  });

  test('leaving a draftless empty session deletes it on the agent', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('notes');
    await project.newSessionLink.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await expect(project.sessionRow('Untitled')).toBeVisible();
    // A draft saved the last test's session; without one, the empty session
    // this tab created is deleted on leave ('deleteEmptySessions: always' is
    // the seeded preference), its row going with it.
    const seeded = conn.project('agent-mission-control');
    await seeded.expand();
    await seeded.sessionRow('Fix auth bug').click();
    await expect(session.crumb('Fix auth bug')).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(1);
    await expect(project.sessionRow('Untitled')).toHaveCount(0);
  });

  test('a session the tab did not create is never deleted on leave', async ({
    page,
    context,
    agent,
    oracleState,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    // One tab creates an empty session; a second visits it and leaves. The
    // visitor did not make it, and leave-cleanup is scoped to the tab's own
    // creations — however empty the session looks, leaving deletes nothing.
    const rail = new Rail(page);
    const conn = rail.connection('fake-v2');
    await conn.expand();
    const project = conn.project('notes');
    await project.newSessionLink.click();
    const session = new SessionPage(page);
    await session.composer.textarea.waitFor({ state: 'visible' });
    await expect(project.sessionRow('Untitled')).toBeVisible();
    const href = await page.evaluate(() => location.href);

    const page2 = await context.newPage();
    attachOracles(page2, agent, oracleState);
    await page2.goto(href);
    const session2 = new SessionPage(page2);
    await session2.composer.textarea.waitFor({ state: 'visible' });
    const rail2 = new Rail(page2);
    const conn2 = rail2.connection('fake-v2');
    await conn2.expand();
    const seeded2 = conn2.project('agent-mission-control');
    await seeded2.expand();
    await seeded2.sessionRow('Fix auth bug').click();
    await expect(session2.crumb('Fix auth bug')).toBeVisible();
    await settled(page, agent);
    await settled(page2, agent);
    // No delete left the visitor's tab, and the row — the way back — stays.
    expect(agent.log.count('session/delete')).toBe(0);
    await expect(project.sessionRow('Untitled')).toBeVisible();
    // Closing the second tab closes its socket on purpose.
    allow.socketClose();
    await page2.close();
    await settled(page, agent);
  });

  test('a reload keeps the draft and the session that holds it', async ({ page, agent, allow }) => {
    const { session, project } = await newDraftSession(page, agent, 'a message in progress');
    // A reload with nothing but text asks nothing; accept would let a stray
    // ask pass unnoticed, so record instead.
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.accept();
    });
    allow.socketClose();
    await page.reload();
    await expect(session.composer.textarea).toHaveValue('a message in progress');
    // The session is the agent's, listed with its draft-less emptiness, so
    // the row — the draft's way back — survives the reload too.
    await expect(project.sessionRow('Untitled')).toBeVisible();
    await settled(page, agent);
    expect(dialogs).toHaveLength(0);
  });

  test('sending the draft clears it for good', async ({ page, agent, allow }) => {
    const { session } = await newDraftSession(page, agent, 'on its way');
    await session.composer.send.click();
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
    // A reload proves the clear was stored, not just shown: a kept draft
    // would fill the box again.
    allow.socketClose();
    await page.reload();
    await expect(session.composer.textarea).toHaveValue('');
    await settled(page, agent);
  });

  test('deleting the session from the rail takes its draft with it', async ({ page, agent }) => {
    const { session, project } = await newDraftSession(page, agent, 'doomed words');
    expect(await session.composer.textarea.inputValue()).toBe('doomed words');
    const confirmations: string[] = [];
    page.once('dialog', (dialog) => {
      confirmations.push(dialog.message());
      void dialog.accept();
    });
    const row = project.sessionRow('Untitled');
    await row.hover();
    await project.sessionActions('Untitled').click();
    await menu(page).item('Delete').click();
    await expect(row).toHaveCount(0);
    await settled(page, agent);
    // The delete says the draft goes too…
    expect(confirmations[0]).toContain('unsent draft');
    // …and it did. The cleanup is user-invisible, so it is asserted from
    // the shared document itself.
    expect(await storedDraftCount(page)).toBe(0);
    expect(agent.log.count('session/delete')).toBe(1);
  });

  test('deleting the open session from its header takes its draft with it', async ({
    page,
    agent,
  }) => {
    const { session, project } = await newDraftSession(page, agent, 'doomed words');
    expect(await session.composer.textarea.inputValue()).toBe('doomed words');
    const confirmations: string[] = [];
    page.once('dialog', (dialog) => {
      confirmations.push(dialog.message());
      void dialog.accept();
    });
    await session.actionsButton.click();
    await menu(page).item('Delete session').click();
    // The header delete warns about the draft as the rail's does…
    expect(confirmations[0]).toContain('unsent draft');
    // …and the view lands on the deleted session's project, the draft gone
    // with the session. The cleanup is user-invisible, so it is asserted
    // from the shared document itself.
    const browse = new BrowsePage(page);
    await expect(browse.heading).toHaveText('Project');
    await expect(browse.projectPath).toHaveText('/home/user/notes');
    await expect(project.sessionRow('Untitled')).toHaveCount(0);
    await settled(page, agent);
    expect(await storedDraftCount(page)).toBe(0);
    expect(agent.log.count('session/delete')).toBe(1);
    // Opening another session releases the deleted one: the release must
    // not delete it a second time on the agent.
    await project.sessionRow('Summarize meeting notes').click();
    await expect(session.crumb('Summarize meeting notes')).toBeVisible();
    await settled(page, agent);
    expect(agent.log.count('session/delete')).toBe(1);
  });

  test('a session the agent no longer has loses its draft on open', async ({
    page,
    agent,
    allow,
  }) => {
    const { session, sessionId } = await newDraftSession(page, agent, 'about to vanish');
    expect(await session.composer.textarea.inputValue()).toBe('about to vanish');
    // The agent deletes it behind the app's back; the reload reopens the
    // URL and is told the session is gone.
    agent.deleteSession(sessionId);
    allow.socketClose();
    await page.reload();
    await expect(session.errorTitle).toContainText('Session not found on this agent');
    await settled(page, agent);
    expect(await storedDraftCount(page)).toBe(0);
  });

  test('a draft crosses tabs as it is typed', async ({
    page,
    context,
    agent,
    oracleState,
    allow,
  }) => {
    const { session } = await newDraftSession(page, agent, '');
    const href = await page.evaluate(() => location.href);
    const page2 = await context.newPage();
    attachOracles(page2, agent, oracleState);
    await page2.goto(href);
    const session2 = new SessionPage(page2);
    await expect(session2.composer.textarea).toHaveValue('');
    // Typing here…
    await session.composer.type('written in the first tab');
    // …arrives there without a reload: the shared document carries it.
    await expect(session2.composer.textarea).toHaveValue('written in the first tab');
    await settled(page, agent);
    await settled(page2, agent);
    // Closing the second tab is the app closing its own socket, on purpose.
    allow.socketClose();
    await page2.close();
  });

  test('unloading with queued images asks; the words are kept anyway', async ({
    page,
    agent,
    allow,
  }) => {
    const { session } = await newDraftSession(page, agent, 'the words stay');
    await session.composer.fileInput.setInputFiles({
      name: 'pixel.png',
      mimeType: 'image/png',
      buffer: PIXEL_PNG,
    });
    await expect(session.composer.thumbs).toHaveCount(1);
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type());
      void dialog.accept();
    });
    allow.socketClose();
    await page.reload();
    expect(dialogs).toEqual(['beforeunload']);
    // The images were this tab's only: after the reload they are gone…
    await expect(session.composer.thumbs).toHaveCount(0);
    // …but the words were stored.
    await expect(session.composer.textarea).toHaveValue('the words stay');
    await settled(page, agent);
  });
});

/**
 * Create a never-prompted session with a draft in the `notes` project, over
 * the rail's per-project New session link: the draft then hangs off a real
 * session id, the shape a user's half-written message is really in.
 */
async function newDraftSession(
  page: Page,
  agent: FakeAgentServer,
  draft: string,
): Promise<{ session: SessionPage; sessionId: string; project: RailProject }> {
  await seed(page, agent);
  await page.goto('/');
  const rail = new Rail(page);
  const conn = rail.connection('fake-v2');
  await conn.expand();
  const project = conn.project('notes');
  await project.newSessionLink.click();
  const session = new SessionPage(page);
  await session.composer.textarea.waitFor({ state: 'visible' });
  if (draft) await session.composer.type(draft);
  const sessionId = (page.url().match(/\/s\/([^/?]+)/) ?? [])[1] ?? '';
  if (!sessionId) throw new Error('no session id in the URL after New session');
  return { session, sessionId, project };
}

/** How many draft texts the shared document holds. */
async function storedDraftCount(page: Page): Promise<number> {
  const raw = await page.evaluate(() => localStorage.getItem('agent-mission-control:v1'));
  const doc = JSON.parse(raw ?? '{}') as {
    drafts?: Record<string, Record<string, string>>;
  };
  return Object.values(doc.drafts ?? {}).reduce(
    (count, sessions) => count + Object.keys(sessions).length,
    0,
  );
}
