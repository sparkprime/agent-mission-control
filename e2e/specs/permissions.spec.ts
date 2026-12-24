import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import type { Profile } from '../fake-agent/wire';

/**
 * Permissions and elicitation: the inline card, allow/deny, the
 * elicitation form, degradation, overlapping requests, and a drop with a
 * card open.
 */
const PROFILES: Profile[] = ['v2', 'v1'];

for (const profile of PROFILES) {
  test.describe(`permissions and elicitation (${profile})`, () => {
    test('the card renders inline at its tool call', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);
      await session.composer.send_('run the suite');
      await expect(session.permission.root).toContainText('Run `npm test`?');
      // Exactly one card, positioned after the tool call it concerns.
      await expect(session.permission.all).toHaveCount(1);
      const callBox = await transcript.toolCallRow('Run npm test').boundingBox();
      const cardBox = await session.permission.all.first().boundingBox();
      expect(callBox).not.toBeNull();
      expect(cardBox).not.toBeNull();
      expect(cardBox!.y).toBeGreaterThan(callBox!.y);
    });

    test('allow completes the turn', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('run the suite');
      await session.permission.option('Allow once').click();
      await expect(session.permission.all).toHaveCount(0);
      await expect(session.composer.send).toBeVisible();
      await settled(page, agent);
    });

    test('an elicitation form submits an answer', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('please elicit a framework choice');
      await expect(session.elicitation.root).toContainText('Which test framework');
      await session.elicitation.choice('Vitest').click();
      await expect(session.elicitation.accept).toBeEnabled();
      await session.elicitation.accept.click();
      await expect(session.elicitation.all).toHaveCount(0);
      // The turn completed (the elicitation branch asks no permission).
      await expect(session.composer.send).toBeVisible();
      await settled(page, agent);
    });

    // The shape opencode sends for its `question` tool: the header is the field
    // title, the question is its description, and a free-text `<key>_custom`
    // sibling stands for "type your own answer".
    const questions = {
      mode: 'form',
      message: 'Questions',
      requestedSchema: {
        type: 'object',
        properties: {
          q0: {
            type: 'string',
            title: 'Finalize scope',
            description: 'Which older streaming messages should be finalized?',
            oneOf: [
              { const: 'any', title: 'Any role', description: 'Stops every older message.' },
              { const: 'same', title: 'Same role only', description: 'Stops older thoughts.' },
            ],
          },
          q0_custom: {
            type: 'string',
            title: 'Finalize scope (other)',
            description: 'Type your own answer',
          },
          q1: {
            type: 'array',
            title: 'Tool calls',
            description: 'Which events should stop a streaming thought?',
            items: {
              anyOf: [
                { const: 'tool', title: 'Tool calls', description: 'The agent moved on.' },
                { const: 'message', title: 'Messages' },
              ],
            },
          },
          q1_custom: {
            type: 'string',
            title: 'Tool calls (other)',
            description: 'Add your own answer',
          },
          q2: {
            type: 'string',
            title: 'Notes',
            description: 'Anything else worth noting?',
          },
        },
        required: [],
      },
    };

    test('a question reads before its answers, and "other" is one more answer', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const opened = await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('run the suite');
      await expect(session.permission.all).toHaveCount(1);
      const reply = agent.request(opened.sessionId, { kind: 'elicitation', params: questions });

      // Three questions, not five: the `_custom` fields are folded in.
      await expect(session.elicitation.questions).toHaveCount(3);
      await expect(session.elicitation.root).not.toContainText('(other)');
      // The question is above its answers, and each answer shows its description.
      const question = await session.elicitation.questions.first().boundingBox();
      const answer = await session.elicitation.choice('Any role').boundingBox();
      expect(question!.y).toBeLessThan(answer!.y);
      await expect(session.elicitation.choice('Any role')).toContainText('Stops every older');

      await session.elicitation.choice('Type your own answer').first().click();
      await expect(session.elicitation.ownAnswer.first()).toBeFocused();
      await session.elicitation.ownAnswer.first().fill('Only the last thought');
      await session.elicitation.choice('The agent moved').click();
      await session.elicitation.accept.click();

      // A picked own answer replaces the fixed one rather than adding to it.
      const answered = (await reply) as { action: string; content: Record<string, unknown> };
      expect(answered.action).toBe('accept');
      expect(answered.content).toEqual({ q0_custom: 'Only the last thought', q1: ['tool'] });
      await expect(session.elicitation.all).toHaveCount(0);
      await session.permission.option('Allow once').click();
      await expect(session.composer.send).toBeVisible();
      await settled(page, agent);
    });

    test('a fixed answer wins over a typed one the user moved away from', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const opened = await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('run the suite');
      await expect(session.permission.all).toHaveCount(1);
      const reply = agent.request(opened.sessionId, { kind: 'elicitation', params: questions });

      await session.elicitation.choice('Type your own answer').first().click();
      await session.elicitation.ownAnswer.first().fill('never mind');
      await session.elicitation.choice('Same role only').click();
      await expect(session.elicitation.ownAnswer).toHaveCount(0);
      await session.elicitation.accept.click();

      const answered = (await reply) as { action: string; content: Record<string, unknown> };
      expect(answered.action).toBe('accept');
      expect(answered.content).toEqual({ q0: 'same' });
      await session.permission.option('Allow once').click();
      await expect(session.composer.send).toBeVisible();
      await settled(page, agent);
    });

    test('free-text answers are multiline boxes', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const opened = await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('run the suite');
      await expect(session.permission.all).toHaveCount(1);
      const reply = agent.request(opened.sessionId, { kind: 'elicitation', params: questions });

      // Enter starts a new line, and the own-answer box grows to fit it.
      await session.elicitation.choice('Type your own answer').first().click();
      const own = session.elicitation.ownAnswer.first();
      await expect(own).toBeFocused();
      const oneLine = (await own.boundingBox())!;
      await own.fill('Only the last thought');
      await own.press('Enter');
      await own.type('plus a note');
      expect((await own.boundingBox())!.height).toBeGreaterThan(oneLine.height);

      // A question without fixed answers is a multiline box too.
      const plain = session.elicitation.field('q2');
      await plain.fill('a note');
      await plain.press('Enter');
      await plain.type('and more');
      await session.elicitation.accept.click();

      const answered = (await reply) as { action: string; content: Record<string, unknown> };
      expect(answered.action).toBe('accept');
      expect(answered.content).toEqual({
        q0_custom: 'Only the last thought\nplus a note',
        q2: 'a note\nand more',
      });
      await expect(session.elicitation.all).toHaveCount(0);
      await session.permission.option('Allow once').click();
      await expect(session.composer.send).toBeVisible();
      await settled(page, agent);
    });
    test('an agent without elicitation capability skips the form', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      agent.capabilities(profile, { elicitation: false });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('please elicit something');
      await expect(session.elicitation.all).toHaveCount(0);
      // The turn goes straight to its permission.
      await session.permission.option('Allow once').click();
      await expect(session.composer.send).toBeVisible();
      await settled(page, agent);
    });

    test('a second request arriving while one is pending renders too', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const opened = await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('run the suite');
      await expect(session.permission.all).toHaveCount(1);
      // A second, agent-initiated request arrives while the first is pending.
      const second = agent.request(opened.sessionId, {
        kind: 'permission',
        params: {
          title: 'Also install dependencies?',
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'no', name: 'No', kind: 'reject_once' },
          ],
        },
      });
      await expect(session.permission.all).toHaveCount(2);
      await session.permission.all
        .filter({ hasText: 'Also install dependencies?' })
        .locator('button', { hasText: 'Allow' })
        .click();
      await session.permission.option('Allow once').click();
      await expect(session.composer.send).toBeVisible();
      expect(await second).toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
      await settled(page, agent);
    });

    test('a request arriving while the session is released waits for the next open', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const first = await openSeededSession(page, agent, { profile });
      // Release the first session by opening another one.
      await openSeededSession(page, agent, {
        profile,
        title: 'Refactor transcript rendering',
      });
      // The agent asks while no view shows the first session.
      const reply = agent.request(first.sessionId, {
        kind: 'permission',
        params: {
          title: 'Run the deploy script?',
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'no', name: 'No', kind: 'reject_once' },
          ],
        },
      });
      // Opening the session again shows the card, and the answer reaches the
      // agent from wherever the card now sits.
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await expect(session.permission.all).toHaveCount(1);
      await session.permission.option('Allow').click();
      expect(await reply).toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
      await settled(page, agent);
      // Releasing a session never stops it: no `session/close` was sent.
      expect(agent.log.count('session/close')).toBe(0);
    });

    test('a card open at navigation comes back with the session', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('run the suite');
      await expect(session.permission.all).toHaveCount(1);
      // Navigate away with the card unanswered, and back: the session kept
      // running on the agent, so its question is still standing.
      await openSeededSession(page, agent, {
        profile,
        title: 'Refactor transcript rendering',
      });
      await openSeededSession(page, agent, { profile });
      await expect(session.permission.all).toHaveCount(1);
      await session.permission.option('Allow once').click();
      await expect(session.composer.send).toBeVisible();
      await settled(page, agent);
      expect(agent.log.count('session/close')).toBe(0);
    });

    test('a request withdrawn while the session is released never shows', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const first = await openSeededSession(page, agent, { profile });
      await openSeededSession(page, agent, {
        profile,
        title: 'Refactor transcript rendering',
      });
      const reply = agent.request(first.sessionId, {
        kind: 'permission',
        params: {
          title: 'Run the deploy script?',
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'no', name: 'No', kind: 'reject_once' },
          ],
        },
      });
      // The agent withdraws the request while nobody shows the session. The
      // peer answers it as cancelled, so the withdrawal is the whole story.
      agent.withdrawRequests();
      await expect(reply).rejects.toThrow(/cancel/i);
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await expect(session.permission.all).toHaveCount(0);
      await settled(page, agent);
    });

    test('a socket drop with a card open reconnects and re-replays', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('interrupted turn');
      await expect(session.permission.all).toHaveCount(1);
      agent.faults.dropSockets('now');
      await expect(new Rail(page).connection(`fake-${profile}`).row).toHaveAttribute(
        'title',
        /reconnecting/i,
      );
      // The backoff is jittered: allow several steps of real time.
      await expect(new Rail(page).connection(`fake-${profile}`).row).toHaveAttribute(
        'title',
        /Connected/,
        { timeout: 20_000 },
      );
      // The re-replay replaced the model: the card is gone, the
      // interrupted turn's messages are in the replayed history.
      await expect(session.permission.all).toHaveCount(0);
      const transcript = new Transcript(page);
      await expect(transcript.userMessage('interrupted turn')).toBeVisible();
      await settled(page, agent);
    });

    test('a request the agent withdraws is dismissed with a note', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('please elicit a framework choice');
      await expect(session.elicitation.root).toContainText('Which test framework');
      // The agent withdraws it (`$/cancel_request`): the form goes, and the
      // transcript says so. The withdrawn turn ends cancelled.
      agent.withdrawRequests();
      await expect(session.elicitation.all).toHaveCount(0);
      await expect(page.locator('.note-line')).toContainText('The agent withdrew a request.');
      await expect(session.composer.sendErrorBadge).toContainText(/cancel/i);
      await settled(page, agent);
    });

    test('an elicitation completed out of band clears the form', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('please elicit a framework choice');
      await expect(session.elicitation.root).toContainText('Which test framework');
      // The agent completed it out of band (`elicitation/complete`): the
      // form goes, and the transcript notes the completion.
      agent.completeElicitation('eli_framework');
      await expect(session.elicitation.all).toHaveCount(0);
      await expect(page.locator('.note-line')).toContainText('Elicitation completed.');
      await settled(page, agent);
    });
  });
}

test.describe('permissions and elicitation (v2 only)', () => {
  test('a request for a tool call that is not in the timeline still renders', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const opened = await openSeededSession(page, agent);
    const session = new SessionPage(page);
    // v2 names the tool call by id and need not have announced it.
    const reply = agent.request(opened.sessionId, {
      kind: 'permission',
      params: {
        title: 'Run an unannounced tool?',
        subject: { type: 'tool_call', toolCall: { toolCallId: 'never_announced' } },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'no', name: 'No', kind: 'reject_once' },
        ],
      },
    });
    await expect(session.permission.root).toContainText('Run an unannounced tool?');
    await session.permission.root.locator('button', { hasText: 'Allow' }).click();
    expect(await reply).toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
    await expect(session.permission.all).toHaveCount(0);
    await settled(page, agent);
  });
});
