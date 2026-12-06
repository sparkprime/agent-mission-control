import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import type { Profile } from '../fake-agent/wire';

/**
 * The green record an answered question leaves in the timeline
 * (`transcript/entities/answer.ts`): the question next to the chosen answer —
 * never the options — placed where the form stood, a prompt landmark like the
 * user's own messages, and client-side only: lost on reload, because no agent
 * replays an answer (`docs/decisions/answered-requests.md`).
 */

const PROFILES: Profile[] = ['v2', 'v1'];

for (const profile of PROFILES) {
  test.describe(`answered questions (${profile})`, () => {
    test('the record shows the question and chosen answer, never the options', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);
      await session.composer.send_('please elicit a framework choice');
      // The framework is required; coverage is optional, and answers Yes/No.
      await session.elicitation.choice('Vitest').click();
      await session.elicitation.field('coverage').check();
      await session.elicitation.accept.click();
      // The headline it was asked under, and each question beside its answer.
      const record = transcript.answer();
      await expect(record).toHaveCount(1);
      await expect(record).toContainText('Which test framework should the scaffold use?');
      await expect(record).toContainText('Vitest');
      await expect(record).toContainText('Enable coverage');
      await expect(record).toContainText('Yes');
      // The options are the form's: an unchosen one never reaches the record.
      await expect(record).not.toContainText('Jest');
      // The form itself is gone.
      await expect(session.elicitation.all).toHaveCount(0);
      await settled(page, agent);
    });

    test('a typed answer is recorded verbatim', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const opened = await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);
      const reply = agent.request(opened.sessionId, {
        kind: 'elicitation',
        params: {
          mode: 'form',
          message: 'Notes for the changelog?',
          requestedSchema: {
            type: 'object',
            properties: {
              note: {
                type: 'string',
                title: 'Note',
                description: 'Anything worth calling out?',
              },
            },
            required: [],
          },
        },
      });
      const box = session.elicitation.field('note');
      await box.fill('the fix was small');
      await session.elicitation.accept.click();
      const answered = (await reply) as { action: string; content: Record<string, unknown> };
      expect(answered.action).toBe('accept');
      expect(answered.content).toEqual({ note: 'the fix was small' });
      await expect(transcript.answer()).toContainText('Anything worth calling out?');
      await expect(transcript.answer()).toContainText('the fix was small');
      await settled(page, agent);
    });

    test('declining and cancelling record the answer given', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);
      await session.composer.send_('please elicit a framework choice');
      await session.elicitation.decline.click();
      await expect(transcript.answer('Declined')).toHaveCount(1);
      await expect(transcript.answer('Declined')).toContainText(
        'Which test framework should the scaffold use?',
      );
      // The turn continues: the agent streams its reply after the record.
      await settled(page, agent);

      await session.composer.send_('please elicit a framework choice again');
      await session.elicitation.all.getByRole('button', { name: 'Cancel' }).click();
      await expect(transcript.answer('Cancelled')).toHaveCount(1);
      await settled(page, agent);
    });

    test('the record sits where the form stood, before the reply', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);
      await session.composer.send_('please elicit a framework choice');
      await session.elicitation.choice('Vitest').click();
      await session.elicitation.accept.click();
      await settled(page, agent);
      const record = await transcript.answer().boundingBox();
      const prompt = await transcript.userMessage('please elicit a framework choice').boundingBox();
      const reply = await transcript.agentMessage().last().boundingBox();
      expect(record).not.toBeNull();
      expect(prompt).not.toBeNull();
      expect(reply).not.toBeNull();
      // After the prompt that asked, before the reply that followed.
      expect(record!.y).toBeGreaterThan(prompt!.y);
      expect(record!.y).toBeLessThan(reply!.y);
    });

    test('the record is a prompt landmark', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);
      await session.composer.send_('please elicit a framework choice');
      await session.elicitation.choice('Vitest').click();
      await session.elicitation.accept.click();
      // A second turn after the answer: the conversation moves on beneath
      // the record, which keeps its place in the timeline.
      await session.composer.send_('run the suite');
      await session.permission.option('Allow once').click();
      await settled(page, agent);

      // The landmarks are the user's messages and the record, in
      // conversation order: the prompt that asked, its answer, then the
      // next prompt.
      const order = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.transcript-scroll .entity.prompt')).map((n) => ({
          answer: !!n.querySelector('app-answer-entity'),
          text: (n.textContent || '').replace(/\s+/g, ' ').trim(),
        })),
      );
      const askedIndex = order.findIndex((l) =>
        l.text.includes('please elicit a framework choice'),
      );
      const recordIndex = order.findIndex((l) => l.answer);
      const nextIndex = order.findIndex((l) => l.text.includes('run the suite'));
      expect(askedIndex).toBeGreaterThanOrEqual(0);
      expect(recordIndex).toBe(askedIndex + 1);
      expect(nextIndex).toBe(recordIndex + 1);

      // Next from the prompt that asked steps onto the record. Sit on that
      // prompt as navigation leaves it, and the next jump lands the record
      // on the navigation line, 12px below the top edge, as far as the
      // content below it allows.
      const prompt = transcript.userMessage('please elicit a framework choice');
      await prompt.evaluate((el) => {
        const scroll = el.closest('.transcript-scroll') as HTMLElement;
        scroll.scrollTop +=
          el.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 12;
      });
      await page.keyboard.press('Alt+ArrowDown');
      const expected = await page.evaluate(() => {
        const scroll = document.querySelector('.transcript-scroll') as HTMLElement;
        const wrap = scroll.querySelector('app-answer-entity')!.closest('.entity') as HTMLElement;
        const align =
          wrap.getBoundingClientRect().top -
          scroll.getBoundingClientRect().top +
          scroll.scrollTop -
          12;
        return Math.min(align, scroll.scrollHeight - scroll.clientHeight);
      });
      await expect
        .poll(async () => Math.abs((await transcript.scrollTop()) - expected))
        .toBeLessThan(1);
      await settled(page, agent);
    });

    test('a URL-mode question records nothing', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const opened = await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);
      const reply = agent.request(opened.sessionId, {
        kind: 'elicitation',
        params: {
          mode: 'url',
          message: 'Sign in with the browser?',
          url: 'https://example.test/login',
        },
      });
      await expect(session.elicitation.root).toContainText('https://example.test/login');
      // "Done" answers cancel without anything answered in-app.
      await session.elicitation.all.getByRole('button', { name: 'Done' }).click();
      expect(await reply).toMatchObject({ action: 'cancel' });
      await expect(session.elicitation.all).toHaveCount(0);
      await expect(transcript.answer()).toHaveCount(0);
      await settled(page, agent);
    });

    test('a permission answer leaves no record', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);
      await session.composer.send_('run the suite');
      await session.permission.option('Allow once').click();
      // A pick between allow and reject is a boolean: no record.
      await expect(transcript.answer()).toHaveCount(0);
      await expect(session.composer.send).toBeVisible();
      await settled(page, agent);
    });

    test(
      'a reload loses the record: it was only this tab' + String.fromCharCode(39) + 's',
      async ({ page, agent }) => {
        await seed(page, agent, { connections: [{ profile }] });
        await page.goto('/');
        await openSeededSession(page, agent, { profile });
        const session = new SessionPage(page);
        const transcript = new Transcript(page);
        await session.composer.send_('please elicit a framework choice');
        await session.elicitation.choice('Vitest').click();
        await session.elicitation.accept.click();
        await settled(page, agent);
        await expect(transcript.answer()).toHaveCount(1);

        // Navigate away and back: the replay carries the agent's side of the
        // turn, and no answer — the agent never re-provides one.
        await openSeededSession(page, agent, {
          profile,
          title: 'Refactor transcript rendering',
        });
        await openSeededSession(page, agent, { profile });
        await expect(transcript.answer()).toHaveCount(0);
        await expect(transcript.userMessage('please elicit a framework choice')).toBeVisible();
        await settled(page, agent);
      },
    );
  });
}
