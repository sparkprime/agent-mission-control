import { test, expect, settled } from '../fixtures';
import type { Page } from '@playwright/test';
import { seed } from '../support/seed';
import type { Profile } from '../fake-agent/wire';
import type { FakeAgentServer } from '../fake-agent/server';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/**
 * Transcript: the replayed demo turn renders its entities, and live turns
 * stream into them, on each protocol version.
 */
const PROFILES: Profile[] = ['v2', 'v1'];

for (const profile of PROFILES) {
  test.describe(`transcript (${profile})`, () => {
    test('a replayed turn renders its entities', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);

      // The user message.
      await expect(
        transcript.userMessage(
          'The auth test started failing after the last merge. Can you find the regression and fix it?',
        ),
      ).toBeVisible();
      // Agent markdown: bold, code, table all render.
      await expect(transcript.agentMessage(/auth test is fixed/)).toBeVisible();

      // The thought block, collapsed by default (a preference).
      await expect(transcript.thoughtHead).toBeVisible();
      await expect(transcript.thoughtBody).toBeHidden();
      await transcript.thoughtHead.click();
      await expect(transcript.thoughtBody).toContainText('failing test');

      // The plan panel: 1 of 3 entries done, entries visible.
      await expect(transcript.planPanel).toContainText('Plan 1/3');
      await expect(transcript.planEntry('Read the failing test')).toBeVisible();
      await expect(transcript.planEntry('Locate the regression')).toBeVisible();

      // Every tool call is its own row, visible without expanding anything.
      await expect(transcript.toolCall('Read src/auth/login.ts')).toBeVisible();
      await expect(transcript.toolCall('Edit src/auth/login.ts')).toBeVisible();
      await expect(transcript.toolCall('Run npm test')).toBeVisible();

      // The diff renders inside the edit call.
      const editRow = transcript.toolCallRow('Edit src/auth/login.ts');
      await editRow.click();
      await expect(page.locator('app-diff-view')).toBeVisible();

      // The run call carries its command: expanded, it shows the field of
      // its raw input ahead of the content, identically on both versions.
      await transcript.toolCallRow('Run npm test').click();
      const runCall = transcript.toolCall('Run npm test');
      await expect(runCall.locator('.input-text')).toHaveText('npm test');
      await expect(runCall.locator('details.raw', { hasText: 'raw input' })).toBeVisible();

      // Replay ends with the turn's usage report: the header meter and
      // cost are restored on load, not only after a live turn ends.
      await expect(session.usageMeter).toBeVisible();
      await expect(session.usageMeter).toHaveAttribute('title', /tokens \(\d+%\)/);
      await expect(session.costLabel).toHaveText(/^\$\d+\.\d\d$/);
      await settled(page, agent);
    });

    // Finished calls pushed live: nothing about them forces the row open, so
    // the tab's memory and the preference decide.
    const pushFinishedRun = async (page: Page, agent: FakeAgentServer) => {
      const { sessionId } = await openSeededSession(page, agent, { profile });
      for (const id of ['run_a', 'run_b']) {
        agent.push(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: id,
          title: `Look at ${id}`,
          name: 'look',
          kind: 'read',
          status: 'completed',
        });
      }
    };

    test('tool calls open as the collapseToolCalls preference says', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }], prefs: { collapseToolCalls: false } });
      await page.goto('/');
      const transcript = new Transcript(page);
      await pushFinishedRun(page, agent);
      await expect(transcript.toolCallRow('Look at run_a')).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      await expect(transcript.toolCallRow('Look at run_b')).toHaveAttribute(
        'aria-expanded',
        'true',
      );

      // The header's buttons set every call.
      await page.getByRole('button', { name: 'Collapse all' }).click();
      await expect(transcript.toolCallRow('Look at run_a')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await page.getByRole('button', { name: 'Expand all' }).click();
      await expect(transcript.toolCallRow('Look at run_a')).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      await settled(page, agent);
    });

    test('tool calls start collapsed by default, and expand-all survives a reload', async ({
      page,
      agent,
      allow,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const transcript = new Transcript(page);

      // The seeded calls start collapsed (the preference).
      await expect(transcript.toolCallRow('Read src/auth/login.ts')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      // Expand all opens every call, and the tab remembers the broadcast: a
      // reload replays the same keys and the calls open again.
      await page.getByRole('button', { name: 'Expand all' }).click();
      await expect(transcript.toolCallRow('Read src/auth/login.ts')).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      allow.socketClose();
      await page.reload();
      await expect(transcript.toolCallRow('Read src/auth/login.ts')).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      await settled(page, agent);
    });

    test('a live turn streams progressively and shows the activity pill', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);

      const mark = agent.log.mark();
      await session.composer.type('stream this');
      await session.composer.send.click();

      // While the turn runs: Stop replaces Send…
      await expect(session.composer.stop).toBeVisible();
      // …and the echoed user message appears before the turn ends.
      await expect(transcript.userMessage('stream this')).toBeVisible();

      // The fake asks permission on every normal turn: answer it.
      await session.permission.option('Allow once').click();

      // The turn completes: Send returns, the agent message rendered, and
      // the pill carries the stop reason
      // ("Ended" for end_turn). The turn's message is a *new* one after the
      // replayed history.
      await expect(session.composer.send).toBeVisible();
      await expect(session.activityPill).toHaveText(/Ended/);
      await expect(transcript.agentMessage(/auth test is fixed/).last()).toBeVisible();
      // Usage arrived with the turn.
      await expect(session.usageMeter).toHaveAttribute('title', /tokens \(\d+%\)/);
      await settled(page, agent);
      expect(agent.log.count('session/prompt', mark)).toBe(1);
    });

    test('a streamed message joins its chunks into one markdown document', async ({
      page,
      agent,
      allow,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);

      // The fake streams the reply as chunks split mid emphasis, inside
      // the code fence and mid table row. ACP text
      // content: adjacent text blocks are one continuous text — so the emphasis,
      // fence and table each render as one element, not fragments.
      await session.composer.send_('stream this');
      await session.permission.option('Allow once').click();
      await expect(session.composer.send).toBeVisible();
      const live = transcript.agentMessage(/auth test is fixed/).last();
      if (profile === 'v2') {
        await expect(live.locator('strong')).toHaveText('What changed');
        await expect(live.locator('.code-block')).toHaveCount(1);
        await expect(live.locator('table')).toHaveCount(1);
        await expect(live.locator('td').filter({ hasText: '32 passed' })).toBeVisible();
      } else {
        // v1's reply splits the `login()` code span across chunks.
        await expect(live.locator('code').first()).toHaveText('login()');
      }

      // Reload: replay re-sends the recorded turn, chunk by chunk, and
      // the rendered document is the same — the reload must not be what
      // makes a streamed message render right.
      allow.socketClose();
      await page.reload();
      await session.composer.textarea.waitFor({ state: 'visible' });
      const replayed = transcript.agentMessage(/auth test is fixed/).last();
      if (profile === 'v2') {
        await expect(replayed.locator('strong')).toHaveText('What changed');
        await expect(replayed.locator('.code-block')).toHaveCount(1);
        await expect(replayed.locator('table')).toHaveCount(1);
      } else {
        await expect(replayed.locator('code').first()).toHaveText('login()');
      }
      await settled(page, agent);
    });

    test('a superseded thought stops spinning mid-turn', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);

      await session.composer.type('two thoughts');
      await session.composer.send.click();

      // Held at the permission card, mid-turn: the plan, tool calls and
      // terminal that followed the live thought superseded it, so its
      // header no longer spins even though the turn is still running
      // — only the newest streaming message owns the spinner.
      await expect(session.composer.stop).toBeVisible();
      await expect(transcript.thoughts).toHaveCount(2);
      await expect(transcript.thoughtSpinner).toHaveCount(0);
      await expect(transcript.thoughtHead.filter({ hasText: 'Thought' })).toHaveCount(2);
      // The superseded thought rendered complete: expanding it shows what
      // streamed.
      await transcript.thoughtHead.nth(1).click();
      await expect(transcript.thoughtBody).toContainText('failing test');

      await session.permission.option('Allow once').click();

      // The turn continues past the terminal to a second thought, and the
      // agent's reply supersedes it: every thought ends complete.
      await expect(session.composer.send).toBeVisible();
      await expect(transcript.agentMessage(/auth test is fixed/).last()).toBeVisible();
      await expect(transcript.thoughts).toHaveCount(3);
      await expect(transcript.thoughtSpinner).toHaveCount(0);
      await transcript.thoughtHead.nth(2).click();
      await expect(transcript.thoughtBody.last()).toContainText('verify the suite passes');
      await settled(page, agent);
    });

    test('deny cancels the pending tool call', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('please run');
      await session.permission.option('Reject').click();
      const runCall = page.locator('app-tool-call .tool').filter({ hasText: 'Run npm test' });
      await expect(runCall).toHaveClass(/cancelled/);
      await expect(session.composer.send).toBeVisible();
      await settled(page, agent);
    });

    test('a message renders its content blocks as chips and images', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const { sessionId } = await openSeededSession(page, agent, { profile });
      const transcript = new Transcript(page);
      const pixel =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
      // Chunks sharing a messageId append to one message on both versions.
      const blocks: Record<string, unknown>[] = [
        { type: 'text', text: 'Everything I looked at:' },
        { type: 'resource_link', uri: 'https://example.com/notes.md', name: 'notes.md' },
        { type: 'resource', resource: { uri: 'file:///etc/hosts', name: 'hosts' } },
        { type: 'image', data: pixel, mimeType: 'image/png' },
        { type: 'image', uri: 'file:///var/photo.png' },
        { type: 'image' },
        { type: 'hologram', resolution: 'high' },
      ];
      for (const content of blocks) {
        agent.push(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg_blocks',
          content,
        });
      }
      const message = transcript.agentMessage(/Everything I looked at/);
      // A resource_link chips its name, and links nowhere.
      await expect(message.locator('.chip.path', { hasText: 'notes.md' })).toHaveCount(1);
      // An embedded resource chips its uri (the browser has no filesystem).
      await expect(message.locator('.chip', { hasText: 'file:///etc/hosts' })).toBeVisible();
      // An embedded image renders directly, and a click enlarges it.
      const embedded = message.locator('app-image-thumb img').first();
      await expect(embedded).toHaveAttribute('src', `data:image/png;base64,${pixel}`);
      await embedded.click();
      await expect(embedded).toHaveClass(/big/);
      await embedded.click();
      await expect(embedded).not.toHaveClass(/big/);
      // A non-https image is never fetched: its uri shows as the placeholder.
      const remote = message.locator('app-image-thumb').filter({
        hasText: 'var/photo.png',
      });
      await expect(remote.getByRole('button', { name: /Load image — file/ })).toBeVisible();
      // An image with no data and no uri at all says so, and is not dropped.
      const empty = message.locator('app-image-thumb').filter({ hasText: '(image without data)' });
      await expect(empty).toBeVisible();
      // A block kind this UI does not know is labelled, not dropped.
      await expect(message).toContainText('unsupported content: hologram');
      await settled(page, agent);
    });

    test('the diff view honours the split preference', async ({ page, agent }) => {
      await seed(page, agent, {
        connections: [{ profile }],
        prefs: { diffView: 'split' },
      });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const transcript = new Transcript(page);
      const editRow = transcript.toolCallRow('Edit src/auth/login.ts');
      await editRow.click();
      const table = page.locator('app-diff-view .diff-split');
      await expect(table).toBeVisible();
      // Side by side: the old text on one side, the new on the other, line
      // numbers in their own columns.
      const del = table.locator('tr.del').filter({ hasText: '!token) return null;' });
      await expect(del).toContainText('if (!token) return null;');
      const add = table.locator('tr.add').filter({ hasText: 'audit' });
      await expect(add).toContainText(/audit/);
      await expect(del.locator('td.old')).toBeVisible();
      await expect(add.locator('td.new')).toBeVisible();
      await settled(page, agent);
    });
  });
}
