import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import type { Profile } from '../fake-agent/wire';
import type { FakeAgentServer } from '../fake-agent/server';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/**
 * Running work, and what the UI claims about it. Elapsed times are measured
 * client-side (`docs/decisions/observed-timing.md`): a running row ticks, and
 * a call the agent never reported ending is marked "no end reported" rather
 * than spun forever, at a turn's end, a replay's end and a socket loss
 * (`docs/decisions/unreported-ends.md`). The strip under the transcript lists
 * what is confirmed running, plus v2's protocol-reported background work the
 * timeline never showed.
 */
const PROFILES: Profile[] = ['v2', 'v1'];

/** The unfinished call the `abandon` script streams. */
const GHOST = 'Run npm run watch';
/** A seeded session in the same project as the default, to navigate away to. */
const OTHER_TITLE = 'Add dark mode toggle to settings';
/** A full elapsed or duration: `150ms`, `1.0s`, `12s`, `2m 5s`. */
const ELAPSED = /^(\d+(\.\d+)?(ms|s)|\d+m \d+s)$/;

/**
 * A live tool call in progress, pushed without a turn behind it: both wire
 * shapes accept it as an update that creates the call, and it never ends
 * until the test says so.
 */
function startStalled(agent: FakeAgentServer, sessionId: string): void {
  agent.push(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call_stalled',
    title: GHOST,
    name: 'run',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command: 'npm run watch' },
  });
}

for (const profile of PROFILES) {
  test.describe(`running work (${profile})`, () => {
    test('a running call ticks its elapsed, then freezes it when it ends', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const { sessionId } = await openSeededSession(page, agent, { profile });
      const transcript = new Transcript(page);

      startStalled(agent, sessionId);
      await expect(transcript.toolCallSpinner(GHOST)).toBeVisible();
      // The elapsed is measured here from the first observation: within a
      // second it reads in seconds, and it keeps counting.
      const time = transcript.toolCallTime(GHOST);
      await expect(time).toHaveText(ELAPSED);
      // Past the first second it reads in seconds, and it keeps counting.
      await expect(time).toHaveText(/^\d+(\.\d+)?s$/, { timeout: 5000 });
      const before = await time.innerText();
      await page.waitForTimeout(1200);
      await expect(time).not.toHaveText(before);

      // The call ends: the last elapsed freezes into its final duration and
      // stays put, and the row stops spinning.
      agent.push(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_stalled',
        status: 'completed',
      });
      await expect(transcript.toolCallSpinner(GHOST)).toHaveCount(0);
      const frozen = await time.innerText();
      expect(frozen).toMatch(ELAPSED);
      await page.waitForTimeout(1200);
      await expect(time).toHaveText(frozen);
      await settled(page, agent);
    });

    test('the strip lists running work, jumps to it, and clears when it ends', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const { sessionId } = await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);

      // Nothing runs: no strip.
      await expect(session.workStrip).toHaveCount(0);

      startStalled(agent, sessionId);
      const item = session.workStripItem(GHOST);
      await expect(item).toBeVisible();
      await expect(item.locator('.strip-time')).toHaveText(ELAPSED);
      // The chip is the one piece of running work: everything else ended.
      await expect(page.locator('app-work-strip .strip-item')).toHaveCount(1);

      // The chip jumps to its row and opens it.
      await item.click();
      await expect(transcript.toolCallRow(GHOST)).toHaveAttribute('aria-expanded', 'true');

      // The call ends: the strip says so by leaving.
      agent.push(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_stalled',
        status: 'completed',
      });
      await expect(session.workStrip).toHaveCount(0);
      await settled(page, agent);
    });

    test('a call the turn ends without finishing is marked, not spun', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);

      // The `abandon` script streams a call as running, then ends the turn
      // without its final update: the sparse-harness habit of going quiet.
      await session.composer.type('abandon the watcher');
      await session.composer.send.click();
      await expect(session.activityPill).toHaveText(/Ended/);

      // The row shows this client stopped believing it runs: the dashed
      // marker, not a spinner, and nothing in the strip.
      await expect(transcript.toolCallUnconfirmed(GHOST)).toBeVisible();
      await expect(transcript.toolCallUnconfirmed(GHOST)).toHaveAttribute(
        'title',
        'The agent never reported this call ending',
      );
      await expect(transcript.toolCallSpinner(GHOST)).toHaveCount(0);
      await expect(session.workStripItem(GHOST)).toHaveCount(0);
      await settled(page, agent);
    });

    test('a reload marks the call the replay ends on', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const transcript = new Transcript(page);

      await session.composer.send_('abandon the watcher');
      await expect(session.activityPill).toHaveText(/Ended/);
      // The turn's end already marked the unfinished call.
      await expect(transcript.toolCallUnconfirmed(GHOST)).toBeVisible();

      // Away and back: the replayed history ends on the unfinished call,
      // and the mark is re-made where the replay stops.
      await openSeededSession(page, agent, { profile, title: OTHER_TITLE });
      await openSeededSession(page, agent, { profile });
      await expect(transcript.toolCallUnconfirmed(GHOST)).toBeVisible();
      await expect(transcript.toolCallSpinner(GHOST)).toHaveCount(0);
      // A history that stops mid-call is not a running one, in the strip either.
      await expect(session.workStripItem(GHOST)).toHaveCount(0);
      await settled(page, agent);
    });
  });
}

test('v2: background work the timeline never shows is counted, not spun', async ({
  page,
  agent,
}) => {
  await seed(page, agent);
  await page.goto('/');
  const { sessionId } = await openSeededSession(page, agent);
  const session = new SessionPage(page);
  const transcript = new Transcript(page);

  // A terminal the agent owns but never showed in this timeline: only the
  // report says it exists, so the strip counts it instead of listing it.
  agent.push(sessionId, {
    sessionUpdate: 'state_update',
    state: 'running',
    background: [{ type: 'terminal', terminalId: 'term_side' }],
  });
  await expect(session.activityPill).toHaveText('Running');
  await expect(session.workStrip).toContainText('+1 in background');

  // A terminal the timeline does know: listed as the running work it is.
  agent.push(sessionId, {
    sessionUpdate: 'terminal_update',
    terminalId: 'term_dev',
    command: 'npm run dev',
    cwd: '/home/user/agent-mission-control',
  });
  const item = session.workStripItem('npm run dev');
  await expect(item).toBeVisible();
  await expect(item.locator('.strip-time')).toHaveText(ELAPSED);

  // The agent goes idle without reporting the terminal: the client stops
  // believing, and says so.
  agent.push(sessionId, {
    sessionUpdate: 'state_update',
    state: 'idle',
    stopReason: 'end_turn',
    background: [],
  });
  await expect(session.activityPill).toHaveText('Ended');
  await expect(item).toHaveCount(0);
  await expect(transcript.terminalUnconfirmed).toBeVisible();
  await expect(transcript.terminal.locator('.spinner')).toHaveCount(0);

  // The agent reports it again, as background work behind a new turn: the
  // belief is back, and the row spins once more.
  agent.push(sessionId, {
    sessionUpdate: 'state_update',
    state: 'running',
    background: [{ type: 'terminal', terminalId: 'term_dev' }],
  });
  await expect(item).toBeVisible();
  await expect(transcript.terminal.locator('.spinner')).toBeVisible();
  await expect(transcript.terminalUnconfirmed).toHaveCount(0);

  // And idle again, this time still reporting it: it stays running behind
  // the turn, exactly as reported.
  agent.push(sessionId, {
    sessionUpdate: 'state_update',
    state: 'idle',
    stopReason: 'end_turn',
    background: [{ type: 'terminal', terminalId: 'term_dev' }],
  });
  await expect(session.activityPill).toHaveText('Ended');
  await expect(item).toBeVisible();
  await expect(transcript.terminal.locator('.spinner')).toBeVisible();
  await settled(page, agent);
});

test('v1: a dropped socket marks the running call', async ({ page, agent }) => {
  await seed(page, agent, { connections: [{ profile: 'v1' }] });
  await page.goto('/');
  const { sessionId } = await openSeededSession(page, agent, { profile: 'v1' });
  const transcript = new Transcript(page);

  startStalled(agent, sessionId);
  await expect(transcript.toolCallSpinner(GHOST)).toBeVisible();

  // The socket drops mid-work: the call is no longer confirmed running, and
  // the row says so instead of spinning.
  agent.faults.dropSockets('now');
  await expect(new Rail(page).connection('fake-v1').row).toHaveAttribute('title', /reconnecting/i);
  await expect(transcript.toolCallUnconfirmed(GHOST)).toBeVisible();
  await expect(transcript.toolCallSpinner(GHOST)).toHaveCount(0);

  // The reconnect replays: the call is unfinished history, still marked.
  await expect(new Rail(page).connection('fake-v1').row).toHaveAttribute('title', /Connected/, {
    timeout: 20_000,
  });
  await expect(transcript.toolCallUnconfirmed(GHOST)).toBeVisible();
  await settled(page, agent);
});
