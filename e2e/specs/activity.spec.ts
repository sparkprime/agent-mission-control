import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/**
 * Session activity as the connection knows it, not the view that happens to
 * be open: the rail marks a working session no view shows, a reopen starts
 * from the last known truth instead of a default, a v2 reopen takes the
 * agent's live snapshot over the history it replays, and a v1 session the
 * client cannot observe is inferred from live work evidence and demoted when
 * it goes quiet.
 */

// The two seeded sessions these tests move between, both in the first project.
const BUSY_TITLE = 'Fix auth bug';
const OTHER_TITLE = 'Add dark mode toggle to settings';
const PROJECT = 'agent-mission-control';

test.describe('session activity across views and reconnects', () => {
  for (const profile of ['v2', 'v1'] as const) {
    test(`a working session keeps its spinner in the rail and its status on return (${profile})`, async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      // v1 reports no state, so the busy session is the client's own in-flight
      // prompt: hang it, and the turn runs until the test ends.
      if (profile === 'v1') agent.faults.hang('session/prompt');
      await page.goto('/');
      await openSeededSession(page, agent, { profile, title: BUSY_TITLE });
      const session = new SessionPage(page);
      await session.composer.send_('a turn that outlives the view');
      if (profile === 'v2') {
        // The turn parks at its permission card, and the agent reports
        // running while it waits there.
        await session.permission.all.waitFor({ state: 'visible' });
      }
      await expect(session.activityPill).toHaveText('Running');

      // Away: the row keeps its spinner — the connection knows the session
      // is working, whether or not a view shows it.
      await openSeededSession(page, agent, { profile, title: OTHER_TITLE });
      const rail = new Rail(page);
      const busyRow = rail.connection(`fake-${profile}`).project(PROJECT).sessionRow(BUSY_TITLE);
      await expect(busyRow.locator('.spinner')).toBeVisible();
      if (profile === 'v2') {
        // The parked card is held for the session, so the row asks for input.
        await expect(busyRow.locator('.dot.attention')).toBeVisible();
      }
      await expect(
        rail
          .connection(`fake-${profile}`)
          .project(PROJECT)
          .sessionRow(OTHER_TITLE)
          .locator('.spinner'),
      ).toHaveCount(0);

      // Back: the status is the truth again, not the fresh-model default.
      await openSeededSession(page, agent, { profile, title: BUSY_TITLE });
      await expect(session.activityPill).toHaveText('Running');
      await expect(session.composer.stop).toBeVisible();
      if (profile === 'v2') {
        // Let the parked turn finish so the test can settle.
        await session.permission.option('Allow once').click();
        await expect(session.composer.send).toBeVisible();
      }
      await settled(page, agent);
    });
  }

  test('v1: a session waiting at its card keeps its row marked while away', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v1', title: BUSY_TITLE });
    const session = new SessionPage(page);
    await session.composer.send_('park at the card');
    await expect(session.activityPill).toHaveText('Needs input');

    await openSeededSession(page, agent, { profile: 'v1', title: OTHER_TITLE });
    const row = new Rail(page).connection('fake-v1').project(PROJECT).sessionRow(BUSY_TITLE);
    // Waiting for input, not running: the dot, not the spinner.
    await expect(row.locator('.dot.attention')).toBeVisible();
    await expect(row.locator('.spinner')).toHaveCount(0);

    // The card comes back with the session and still answers.
    await openSeededSession(page, agent, { profile: 'v1', title: BUSY_TITLE });
    await session.permission.option('Allow once').click();
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
  });

  test('v1: a turn that ends while away still reports how it ended', async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile: 'v1', title: BUSY_TITLE });
    const session = new SessionPage(page);
    // Short on purpose: the fake keeps the session's seeded title when a
    // prompt is at most 4 characters, and the row locator below scans by it.
    await session.composer.send_('wrap');
    await session.permission.option('Allow once').click();

    // Away: the turn ends out of sight, and the row's spinner goes with it.
    await openSeededSession(page, agent, { profile: 'v1', title: OTHER_TITLE });
    await settled(page, agent);
    const row = new Rail(page).connection('fake-v1').project(PROJECT).sessionRow(BUSY_TITLE);
    await expect(row.locator('.spinner')).toHaveCount(0);

    // Back: the stop reason the client recorded, not a bare "Idle".
    await openSeededSession(page, agent, { profile: 'v1', title: BUSY_TITLE });
    await expect(session.activityPill).toHaveText('Ended');
    await settled(page, agent);
  });

  test('v2: reopening takes what the agent reports now, not what history says', async ({
    page,
    agent,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    const session = new SessionPage(page);
    // A pushed running report becomes replayed history on the next open; the
    // resume snapshot contradicts it, because the session is not running.
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'running' });
    await expect(session.activityPill).toHaveText('Running');

    await openSeededSession(page, agent, { title: OTHER_TITLE });
    const row = new Rail(page).connection('fake-v2').project(PROJECT).sessionRow(BUSY_TITLE);
    // Away, the last report is all the client has, so the spinner stands.
    await expect(row.locator('.spinner')).toBeVisible();

    await openSeededSession(page, agent);
    await expect(session.activityPill).toHaveText('Idle');
    await expect(row.locator('.spinner')).toHaveCount(0);
    await settled(page, agent);
  });

  test('v1: live work runs a session the client never saw start, and quiet demotes it', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    // The decay window is real minutes the suite will not wait out, so this
    // spec advances the wall clock the app reads — a named browser-API patch,
    // like attention.spec's visibilityState. Timers stay real: the
    // transport's timeouts need them.
    await page.addInitScript(`
      const real = Date.now.bind(Date);
      window.__amcClockOffset = 0;
      Date.now = () => real() + (window.__amcClockOffset || 0);
    `);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent, {
      profile: 'v1',
      title: BUSY_TITLE,
    });
    const session = new SessionPage(page);
    // No turn of this tab's is running — the session was never prompted. A
    // live update from work the client cannot otherwise see is the evidence.
    agent.push(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'still working' },
    });
    await expect(session.activityPill).toHaveText('Running');
    await expect(session.composer.stop).toBeVisible();

    // A tool call observed live lengthens the leash: work inside a tool can
    // stay quiet for a long time without being dead.
    agent.push(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_long',
      title: 'Long build',
      kind: 'execute',
      status: 'in_progress',
    });
    await expect(session.activityPill).toHaveText('Running');

    // Six quiet minutes by the clock the app reads: past the plain evidence
    // window, but the tool call is still within its longer one…
    await page.evaluate('window.__amcClockOffset = 360000');
    agent.push(sessionId, {
      sessionUpdate: 'notice',
      severity: 'info',
      title: 'gone quiet',
      description: 'no evidence for a while',
    });
    await expect(session.activityPill).toHaveText('Running');
    // …and past the tool window too, the next non-work update admits the
    // client cannot tell.
    await page.evaluate('window.__amcClockOffset = 960000');
    agent.push(sessionId, {
      sessionUpdate: 'notice',
      severity: 'info',
      title: 'gone quiet',
      description: 'still nothing',
    });
    await expect(session.activityPill).toHaveText('Activity unknown');
    // Unknown does not brick the composer: the client cannot see work, but it
    // can still send.
    await expect(session.composer.send).toBeVisible();
    await settled(page, agent);
  });

  test('v1: Stop on inferred work releases the composer instead of waiting for an end', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent, {
      profile: 'v1',
      title: BUSY_TITLE,
    });
    const session = new SessionPage(page);
    agent.push(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'working on it' },
    });
    await expect(session.activityPill).toHaveText('Running');

    await session.composer.stop.click();
    await expect(session.activityPill).toHaveText('Activity unknown');
    await expect(session.composer.send).toBeVisible();
    expect(agent.log.count('session/cancel')).toBe(1);

    // The cancelled agent's closing update is not evidence of fresh work.
    agent.push(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'cancelled' },
    });
    await expect(session.composer.send).toBeVisible();
    await expect(session.activityPill).toHaveText('Activity unknown');
    await settled(page, agent);
  });

  test('v2: reconnect confirms consecutive saved prompts one at a time', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v2' }] });
    agent.faults.hang('session/prompt');
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent, { profile: 'v2' });
    const session = new SessionPage(page);
    const transcript = new Transcript(page);
    const first = 'first saved prompt';
    const repeated = 'second saved prompt';
    await session.composer.send_(first);
    await session.composer.send_(repeated);
    await session.composer.send_(repeated);
    await expect.poll(() => agent.log.count('session/prompt')).toBe(3);

    // The agent saved two prompts but the browser received neither echo
    // nor response. There is no history entry for the third send.
    agent.faults.dropSockets('now');
    for (const [index, text] of [first, repeated].entries()) {
      agent.push(sessionId, {
        sessionUpdate: 'user_message',
        messageId: `saved-prompt-${index}`,
        content: [{ type: 'text', text }],
      });
    }
    agent.push(sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'saved-answer',
      content: [{ type: 'text', text: 'response from the saved history' }],
    });

    await expect(transcript.agentMessage('response from the saved history')).toBeVisible();
    await expect(transcript.userMessage(first)).toHaveCount(1);
    await expect(transcript.userMessage(repeated)).toHaveCount(2);
    await expect(page.getByText('Delivery unconfirmed')).toHaveCount(1);
    await expect(transcript.userMessage(repeated).last()).toContainText('Delivery unconfirmed');
    await settled(page, agent);
    expect(agent.log.count('session/prompt')).toBe(3);
  });

  test('v1: reconnect confirms a saved prompt after a send the agent never echoed', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    agent.faults.respond('session/prompt', { stopReason: 'end_turn' }, { once: true });
    agent.faults.hang('session/prompt');
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent, { profile: 'v1' });
    const session = new SessionPage(page);
    const transcript = new Transcript(page);
    const first = 'acknowledged without echo';
    const second = 'saved without acknowledgement';
    await session.composer.send_(first);
    await expect(session.activityPill).toHaveText('Ended');
    await session.composer.send_(second);
    await expect(session.activityPill).toHaveText('Running');
    await expect.poll(() => agent.log.count('session/prompt')).toBe(2);

    agent.faults.dropSockets('now');
    agent.push(sessionId, {
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: first },
    });
    agent.push(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'response to the first prompt' },
    });
    agent.push(sessionId, {
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: second },
    });

    await expect(transcript.agentMessage('response to the first prompt')).toBeVisible();
    await expect(transcript.userMessage(first)).toHaveCount(1);
    await expect(transcript.userMessage(second)).toHaveCount(1);
    await expect(page.getByText('Delivery unconfirmed')).toHaveCount(0);
    await settled(page, agent);
    expect(agent.log.count('session/prompt')).toBe(2);
  });

  test('v1: a lost socket leaves the session honestly unknown until work shows again', async ({
    page,
    agent,
  }) => {
    await seed(page, agent, { connections: [{ profile: 'v1' }] });
    agent.faults.hang('session/prompt');
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent, {
      profile: 'v1',
      title: BUSY_TITLE,
    });
    const session = new SessionPage(page);
    await session.composer.send_('a turn that survives the socket');
    await expect(session.activityPill).toHaveText('Running');

    // The socket drops mid-turn. The turn may or may not survive on the agent
    // — v1 has no way to ask — so the reconnect's reopen says so.
    agent.faults.dropSockets('now');
    await expect(new Rail(page).connection('fake-v1').row).toHaveAttribute(
      'title',
      /reconnecting/i,
    );
    await expect(new Rail(page).connection('fake-v1').row).toHaveAttribute('title', /Connected/, {
      timeout: 20_000,
    });
    await expect(session.activityPill).toHaveText('Activity unknown');

    await expect(page.getByText('Delivery unconfirmed')).toBeVisible();
    await expect(session.composer.sendErrorBadge).toHaveCount(0);
    expect(agent.log.count('session/prompt')).toBe(1);

    // Live work evidence answers what the protocol could not.
    agent.push(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'still going' },
    });
    await expect(session.activityPill).toHaveText('Running');
    await settled(page, agent);
  });
});
