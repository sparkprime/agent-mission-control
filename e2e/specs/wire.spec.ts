import { test, expect, settled } from '../fixtures';
import type { Page } from '@playwright/test';
import { seed } from '../support/seed';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import { menu } from '../pages/menu';
import { picker } from '../pages/picker';

/**
 * Wire semantics, exercised through `push`: patch semantics around the
 * reducer layer — chunks before full updates, plans replaced by `planId`,
 * usage updates, ids shared across entity types, `null` clearing while
 * omission keeps, and malformed updates ignored.
 */
test.describe('wire semantics (via push)', () => {
  test.beforeEach(async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    await openSeededSession(page, agent);
  });

  test('chunks before a full update are replaced by it', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'user_message_chunk',
      messageId: 'wx1',
      content: { type: 'text', text: 'partial answer' },
    });
    await expect(transcript.userMessage('partial answer')).toBeVisible();
    agent.push(sessionId, {
      sessionUpdate: 'user_message',
      messageId: 'wx1',
      content: [{ type: 'text', text: 'The complete message.' }],
    });
    await expect(transcript.userMessage('The complete message.')).toBeVisible();
    // One message, not two: the full update replaced the chunk.
    const seeded = 1;
    await expect(transcript.userMessage()).toHaveCount(seeded + 1);
    await settled(page, agent);
  });

  test('a plan is replaced wholesale by its planId', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: 'default',
        entries: [{ content: 'First plan', priority: 'high', status: 'pending' }],
      },
    });
    await expect(transcript.planEntry('First plan')).toBeVisible();
    agent.push(sessionId, {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: 'default',
        entries: [
          { content: 'Second plan', priority: 'medium', status: 'in_progress' },
          { content: 'Also second', priority: 'low', status: 'pending' },
        ],
      },
    });
    await expect(transcript.planEntry('Second plan')).toBeVisible();
    await expect(transcript.planPanel.locator('.entry')).toHaveCount(2);
    await settled(page, agent);
  });

  test('usage and cost updates reach the header meter', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const session = new SessionPage(page);
    agent.push(sessionId, {
      sessionUpdate: 'usage_update',
      used: 100_000,
      size: 200_000,
      cost: { amount: 0.5, currency: 'USD' },
    });
    await expect(session.usageMeter).toBeVisible();
    // The tooltip carries the token counts and the percent.
    await expect(session.usageMeter).toHaveAttribute('title', /\(50%\) · \$0\.50$/);
    await expect(session.costLabel).toHaveText('$0.50');
    // The bar alone shows the percent, to the eye and to the accessibility
    // tree: half the window is half full.
    await expect(session.usageMeter).toHaveAttribute('aria-valuenow', '50');
    const fillFraction = await session.usageMeter.evaluate((el) => {
      const bar = el.querySelector<HTMLElement>('.usage-bar');
      const fill = el.querySelector<HTMLElement>('.usage-fill');
      return bar && fill ? fill.offsetWidth / bar.offsetWidth : null;
    });
    expect(fillFraction).toBe(0.5);
    await settled(page, agent);
  });

  test('the same id for different entity types stays distinct', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'shared-id',
      title: 'A shared id',
      name: 'shared',
      kind: 'other',
      status: 'completed',
    });
    agent.push(sessionId, {
      sessionUpdate: 'terminal_update',
      terminalId: 'shared-id',
      command: 'echo hello',
      cwd: '/home/user/shared',
    });
    await expect(transcript.toolCall('A shared id')).toBeVisible();
    await expect(transcript.terminal).toBeVisible();
    await settled(page, agent);
  });

  test('null clears a collection while omission keeps it', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    const readCall = transcript.toolCall('Read src/auth/login.ts');
    await readCall.locator('.tool-row').click();
    await expect(readCall.locator('.tool-locations .chip')).toHaveCount(1);

    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_read',
      locations: null,
    });
    await expect(readCall.locator('.tool-locations .chip')).toHaveCount(0);

    // Omission keeps the title.
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_read',
      status: 'in_progress',
    });
    await expect(readCall).toContainText('Read src/auth/login.ts');
    await settled(page, agent);
  });

  test('plan_removed for an unknown plan is a no-op', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, { sessionUpdate: 'plan_removed', planId: 'no-such-plan' });
    await expect(transcript.planPanel).toContainText('Plan 1/3');
    await settled(page, agent);
  });

  test('a malformed update is ignored without an error', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    const before = await transcript.entities.count();
    // A tool_call_update without an id cannot address any entity.
    agent.push(sessionId, { sessionUpdate: 'tool_call_update', status: 'completed' });
    await page.waitForTimeout(300);
    expect(await transcript.entities.count()).toBe(before);
    await settled(page, agent);
  });

  test('a fenced code block is syntax highlighted', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'hl1',
      content: [{ type: 'text', text: '```ts\nconst answer: number = 42;\n```' }],
    });
    const block = transcript.agentMessage(/const answer/).locator('.code-block');
    // The highlighter loads on first use, so the plain block is replaced once it is ready.
    await expect(block.locator('pre.shiki')).toBeVisible();
    await expect(block.locator('pre.shiki span[style*="color"]').first()).toBeVisible();
    await expect(block).toContainText('const answer: number = 42;');
    await settled(page, agent);
  });

  test('terminal output keeps its lines and reads extended colours', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    const output = [
      'one\r\n',
      'two\n',
      '\n',
      '\x1b[31mred\x1b[0m plain\r\n',
      '\x1b[38;5;196mhot\x1b[0m \x1b[38;2;10;20;30mtrue\x1b[0m\n',
      'progress 10%\rprogress 100%\n',
    ].join('');
    agent.push(sessionId, {
      sessionUpdate: 'terminal_update',
      terminalId: 'ansi_term',
      command: 'make',
      cwd: '/home/user',
    });
    agent.push(sessionId, {
      sessionUpdate: 'terminal_output_chunk',
      terminalId: 'ansi_term',
      data: Buffer.from(output, 'utf8').toString('base64'),
    });
    const body = transcript.terminalOutput.locator('pre');
    await expect(body).toContainText('progress 100%');
    // Each line break once: CRLF is one break, a blank line stays a blank
    // line, and a lone carriage return overwrites its line.
    expect(await body.evaluate((el) => el.textContent)).toBe(
      'one\ntwo\n\nred plain\nhot true\nprogress 100%\n',
    );
    // 256-colour and truecolor codes colour their text, and neither reads as
    // a reset or as bold/italic/underline.
    const hot = body.locator('span', { hasText: /^hot/ });
    await expect(hot).toHaveCSS('color', 'rgb(255, 0, 0)');
    await expect(hot).toHaveCSS('font-weight', '400');
    await expect(hot).toHaveCSS('font-style', 'normal');
    const truecolor = body.locator('span', { hasText: /^true/ });
    await expect(truecolor).toHaveCSS('color', 'rgb(10, 20, 30)');
    await settled(page, agent);
  });

  test('a terminal reports its exit code and signal, and a snapshot replaces streamed output', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);

    // A non-zero exit renders a danger badge with the code.
    agent.push(sessionId, {
      sessionUpdate: 'terminal_update',
      terminalId: 'term_exit',
      command: 'cargo test',
      cwd: '/home/user/x',
      size: { columns: 80, rows: 24 },
      exitStatus: { exitCode: 1 },
    });
    const failed = transcript.terminal.filter({ hasText: 'cargo test' });
    await expect(failed.locator('.badge.danger')).toHaveText('exit 1');

    // An exit by signal names the signal.
    agent.push(sessionId, {
      sessionUpdate: 'terminal_update',
      terminalId: 'term_sig',
      command: 'ping example',
      cwd: '/home/user/x',
      exitStatus: { signal: 'SIGKILL' },
    });
    const signalled = transcript.terminal.filter({ hasText: 'ping example' });
    await expect(signalled.locator('.badge.danger')).toHaveText('exit SIGKILL');

    // Chunks are a byte stream: a multi-byte character split across two
    // chunks decodes as the one character it is.
    agent.push(sessionId, {
      sessionUpdate: 'terminal_update',
      terminalId: 'term_utf',
      command: 'echo café',
      cwd: '/home/user',
    });
    const split = Buffer.from('é', 'utf8');
    agent.push(sessionId, {
      sessionUpdate: 'terminal_output_chunk',
      terminalId: 'term_utf',
      data: split.subarray(0, 1).toString('base64'),
    });
    agent.push(sessionId, {
      sessionUpdate: 'terminal_output_chunk',
      terminalId: 'term_utf',
      data: split.subarray(1).toString('base64'),
    });
    agent.push(sessionId, {
      sessionUpdate: 'terminal_output_chunk',
      terminalId: 'term_utf',
      data: Buffer.from(' ok\n', 'utf8').toString('base64'),
    });
    const utf = transcript.terminal.filter({ hasText: 'echo café' });
    await expect(utf.locator('.term-body pre')).toContainText('é ok');

    // A `terminal_update` carrying `output` is a replacement snapshot: the
    // streamed output is gone, and the decoder starts fresh from it.
    agent.push(sessionId, {
      sessionUpdate: 'terminal_update',
      terminalId: 'term_utf',
      output: { data: Buffer.from('replaced\n', 'utf8').toString('base64') },
    });
    await expect(utf.locator('.term-body pre')).toContainText('replaced');
    await expect(utf.locator('.term-body pre')).not.toContainText('é ok');
    await settled(page, agent);
  });

  test('terminal styles cover the SGR palette: bold, dim, italic, underline, backgrounds', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    const output = [
      '\x1b[1mbold\x1b[0m \x1b[2mdim\x1b[22m \x1b[3mitalic\x1b[23m \x1b[4munderlined\x1b[24m\n',
      '\x1b[41mred-bg\x1b[49m \x1b[48;5;17mblue-bg\x1b[49m \x1b[48;2;1;2;3mrgb-bg\x1b[49m\n',
      '\x1b[91mbright\x1b[39m \x1b[mreset\x1b[0m\n',
      '\x1b[38;5mtruncated\x1b[0m\n',
    ].join('');
    agent.push(sessionId, {
      sessionUpdate: 'terminal_update',
      terminalId: 'sgr_term',
      command: 'style tour',
      cwd: '/home/user',
    });
    agent.push(sessionId, {
      sessionUpdate: 'terminal_output_chunk',
      terminalId: 'sgr_term',
      data: Buffer.from(output, 'utf8').toString('base64'),
    });
    const spans = (text: string | RegExp) =>
      transcript.terminal.filter({ hasText: 'style tour' }).locator('span', { hasText: text });
    await expect(spans(/^bold/)).toHaveCSS('font-weight', '600');
    await expect(spans(/^dim/)).toHaveCSS('opacity', '0.6');
    await expect(spans(/^italic/)).toHaveCSS('font-style', 'italic');
    await expect(spans(/^underlined/)).toHaveCSS('text-decoration-line', 'underline');
    // The basic, 256-colour and truecolor background palettes.
    await expect(spans(/^red-bg/)).toHaveCSS('background-color', 'rgb(110, 48, 44)');
    await expect(spans(/^blue-bg/)).toHaveCSS('background-color', 'rgb(0, 0, 95)');
    await expect(spans(/^rgb-bg/)).toHaveCSS('background-color', 'rgb(1, 2, 3)');
    // A bright foreground colour…
    await expect(spans(/^bright/)).toHaveCSS('color', 'rgb(229, 115, 107)');
    // …and a truncated extended colour (`38;5` with no index), which
    // consumes its introducer and colours nothing.
    const truncated = spans(/^truncated/);
    await expect(truncated).toHaveCount(1);
    expect((await truncated.getAttribute('style')) ?? '').not.toContain('color');
    await settled(page, agent);
  });

  test('a markdown plan renders its document, tabs switch plans, and plan_removed withdraws one', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);

    // A markdown plan replaces the seeded one (shared id "default"): the
    // document is the plan, no entries.
    agent.push(sessionId, {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'markdown',
        planId: 'default',
        content: '## Approach\n\nRead the failing test first.',
        path: '/home/user/plan.md',
      },
    });
    await expect(transcript.planPanel.locator('.plan-body')).toContainText('Approach');
    await expect(transcript.planPanel.locator('app-markdown h2')).toHaveText('Approach');

    // A second, item-based plan: tabs appear, one per plan.
    agent.push(sessionId, {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: 'tasks',
        entries: [{ content: 'Task one', priority: 'low', status: 'pending' }],
      },
    });
    await expect(transcript.planPanel.locator('.tab')).toHaveCount(2);
    await transcript.planPanel.locator('.tab', { hasText: 'tasks' }).click();
    await expect(transcript.planPanel.locator('.plan-body')).toContainText('Task one');
    // The active tab is labelled on the head.
    await expect(transcript.planPanel.locator('.chip')).toHaveText('tasks');

    // Removing the second plan withdraws its tab (a lone plan needs none)
    // and falls back to the remaining one.
    agent.push(sessionId, { sessionUpdate: 'plan_removed', planId: 'tasks' });
    await expect(transcript.planPanel.locator('.tab')).toHaveCount(0);
    await expect(transcript.planPanel.locator('.plan-body')).toContainText('Approach');
    agent.push(sessionId, { sessionUpdate: 'plan_removed', planId: 'default' });
    await expect(transcript.planPanel).toHaveCount(0);
    await settled(page, agent);
  });

  test('an available_commands_update mid-session replaces the slash popover list', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const session = new SessionPage(page);
    // The commands the session opened with (init, plan, compact)…
    await session.composer.type('/');
    await expect(session.composer.slashOption('init')).toBeVisible();
    // …are replaced wholesale by the update.
    agent.push(sessionId, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: 'deploy', description: 'Ship the release', input: { hint: 'environment' } },
        { name: 'revert', description: 'Undo the last commit' },
      ],
    });
    await expect(session.composer.slashOption('deploy')).toContainText('Ship the release');
    await expect(session.composer.slashOption('deploy')).toContainText('environment');
    await expect(session.composer.slashOption('revert')).toBeVisible();
    await expect(session.composer.slashOption('init')).toHaveCount(0);
    await settled(page, agent);
  });

  test('a config_option_update mid-session replaces the config bar', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    agent.push(sessionId, {
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          configId: 'fresh',
          name: 'Fresh',
          category: 'model',
          type: 'select',
          currentValue: 'a',
          options: [
            { value: 'a', name: 'A' },
            { value: 'b', name: 'B' },
          ],
        },
      ],
    });
    // The pill's accessible name is `Option: value`, scoped to the bar so a
    // rail row's aria-label ("Actions for …") cannot collide.
    const fresh = picker(page).pill(/^Fresh:/);
    await expect(fresh).toHaveText(/A/);
    // The update replaces the whole list: the mode pill the session opened
    // with is gone.
    await expect(picker(page).pill(/^Mode:/)).toHaveCount(0);
    await settled(page, agent);
  });

  test('a second option of a category lands in the overflow menu', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    agent.push(sessionId, {
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          configId: 'model_first',
          name: 'Model First',
          category: 'model',
          type: 'select',
          currentValue: 'a',
          options: [
            { value: 'a', name: 'A' },
            { value: 'b', name: 'B' },
          ],
        },
        {
          configId: 'model_other',
          name: 'Model Other',
          category: 'model',
          type: 'select',
          currentValue: 'x',
          options: [
            { value: 'x', name: 'Ex' },
            { value: 'y', name: 'Why' },
          ],
        },
      ],
    });
    // The category's first option renders in the bar…
    await expect(picker(page).pill(/Model First/)).toBeVisible();
    // …and the second sits behind the overflow menu, as a row of its own.
    const mark = agent.log.mark();
    await page.getByRole('button', { name: 'More options' }).click();
    const item = menu(page).item('Model Other');
    await expect(item).toBeVisible();
    await expect(item).toContainText('Ex'); // the current value, as a hint
    await item.click();
    await settled(page, agent);
    // Choosing it cycles the option to its next value.
    expect(agent.log.count('session/set_config_option', mark)).toBe(1);
    const call = [...agent.log.entries()]
      .reverse()
      .find((entry) => entry.dir === 'in' && entry.method === 'session/set_config_option');
    expect(call?.params).toMatchObject({ configId: 'model_other', value: 'y' });
  });

  test('notices render by severity, and one without a severity defaults to info', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'notice',
      severity: 'warning',
      title: 'Approaching the context limit',
      description: 'The conversation is 80% of the window.',
    });
    const warning = transcript.notice('Approaching the context limit');
    await expect(warning).toBeVisible();
    await expect(warning).toHaveClass(/warning/);
    await expect(warning).toContainText('80% of the window');
    agent.push(sessionId, {
      sessionUpdate: 'notice',
      title: 'No severity given',
    });
    const info = transcript.notice('No severity given');
    await expect(info).toHaveClass(/info/);
    await settled(page, agent);
  });

  test('the activity pill labels each stop reason the agent reports', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const session = new SessionPage(page);
    const reasons: [string, string][] = [
      ['max_tokens', 'Stopped: token limit'],
      ['max_turn_requests', 'Stopped: turn limit'],
      ['refusal', 'Refused'],
      ['cancelled', 'Cancelled'],
      ['error', 'Stopped with error'],
      ['warp_speed', 'warp_speed'], // an unknown reason is shown as sent
    ];
    for (const [reason, label] of reasons) {
      agent.push(sessionId, { sessionUpdate: 'state_update', state: 'idle', stopReason: reason });
      await expect(session.activityPill).toHaveText(label);
    }
    // The other activity states read on the pill too…
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'running' });
    await expect(session.activityPill).toHaveText('Running');
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'requires_action' });
    await expect(session.activityPill).toHaveText('Needs input');
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'unknown' });
    await expect(session.activityPill).toHaveText('Activity unknown');
    // …and a stop reason is kept until the next idle report replaces it.
    agent.push(sessionId, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
    await expect(session.activityPill).toHaveText('Ended');
    await settled(page, agent);
  });

  test('a compaction runs to completion and shows the summary it kept', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const head = page.locator('app-compaction-entity .comp-head');
    agent.push(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cp1',
      status: 'in_progress',
    });
    await expect(head).toContainText('Context compacted');
    await expect(head.locator('.badge.muted')).toHaveText('in_progress');
    // Summary chunks accumulate into the expandable body.
    agent.push(sessionId, {
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'cp1',
      content: { type: 'text', text: 'The failing auth test was fixed.' },
    });
    agent.push(sessionId, {
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'cp1',
      content: { type: 'text', text: ' All 32 tests pass.' },
    });
    await head.click();
    const body = page.locator('app-compaction-entity .comp-body');
    await expect(body).toContainText('The failing auth test was fixed.');
    await expect(body).toContainText('All 32 tests pass.');
    // Completed: the status badge goes; the summary stays.
    agent.push(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cp1',
      status: 'completed',
    });
    await expect(head.locator('.badge.muted')).toHaveCount(0);
    await expect(body).toContainText('All 32 tests pass.');
    // A failed compaction shows its error beside the status.
    agent.push(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cp2',
      status: 'failed',
      error: 'the provider timed out',
    });
    const failed = page.locator('app-compaction-entity').nth(1);
    await expect(failed.locator('.comp-head .badge.danger')).toHaveText('error');
    await failed.locator('.comp-head').click();
    await expect(failed.locator('.comp-body')).toContainText('the provider timed out');
    await settled(page, agent);
  });

  test('usage with odd cost shapes still reports what it can', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const session = new SessionPage(page);
    // A cost whose amount is not a number reads as 0; a missing currency as
    // the empty string. The meter and the cost label survive with both.
    agent.push(sessionId, {
      sessionUpdate: 'usage_update',
      used: 50_000,
      size: 100_000,
      cost: { amount: 'not-a-number', currency: null },
    });
    await expect(session.usageMeter).toHaveAttribute('title', /\(50%\)/);
    await expect(session.costLabel).toHaveText(/^0\s*$/);
    // `cost: null` clears it: no label at all.
    agent.push(sessionId, {
      sessionUpdate: 'usage_update',
      used: 50_000,
      size: 100_000,
      cost: null,
    });
    await expect(session.costLabel).toHaveCount(0);
    // A non-numeric used count reads as zero of the reported size.
    agent.push(sessionId, {
      sessionUpdate: 'usage_update',
      used: 'many',
      size: 100_000,
    });
    await expect(session.usageMeter).toHaveAttribute('title', /\(0%\)/);
    await settled(page, agent);
  });

  test('an expanded tool call renders every content kind it was given', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    const pixel =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    // Tool-call content wraps content blocks; other kinds ride bare.
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_kinds',
      title: 'Assorted look',
      name: 'look',
      kind: 'other',
      status: 'completed',
      content: [
        { type: 'content', content: { type: 'text', text: 'the run' } },
        { type: 'terminal', terminalId: 't9' },
        { type: 'session', sessionId: 's9' },
        { type: 'content', content: { type: 'image', data: pixel, mimeType: 'image/png' } },
        { type: 'hologram', resolution: 'high' },
      ],
    });
    const call = transcript.toolCall('Assorted look');
    await call.locator('.tool-row').click();
    const body = call.locator('.tool-body');
    // Text, a terminal reference, a session reference, an image, and a
    // chip for the kind this UI does not know.
    await expect(body.locator('.text-body')).toHaveText('the run');
    await expect(body.locator('.chip', { hasText: 'terminal · t9' })).toBeVisible();
    await expect(body.locator('.chip', { hasText: 'session · s9' })).toBeVisible();
    await expect(body.locator('img.content-image')).toHaveAttribute(
      'src',
      `data:image/png;base64,${pixel}`,
    );
    await expect(body).toContainText('unknown content: hologram');

    // Four locations: three by name and a "+1" overflow in the summary.
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_locs',
      title: 'Read four files',
      name: 'read',
      kind: 'read',
      status: 'completed',
      locations: [
        { path: '/a/one.txt' },
        { path: '/a/two.txt' },
        { path: '/b/three.txt' },
        { path: '/b/four.txt' },
      ],
    });
    const locs = transcript.toolCall('Read four files');
    await expect(locs.locator('.tool-summary')).toContainText('+1');
    await locs.locator('.tool-row').click();
    await expect(locs.locator('.tool-locations .chip')).toHaveCount(4);
    await settled(page, agent);
  });

  test('the command shows above the content of an expanded call, with the raw JSON one click away', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_cmd',
      title: 'Run the build',
      name: 'run',
      kind: 'execute',
      status: 'completed',
      rawInput: { command: 'npm run build', cwd: '/home/user/agent-mission-control' },
      rawOutput: { exit: 0 },
      content: [{ type: 'content', content: { type: 'text', text: 'built in 3s' } }],
    });
    const call = transcript.toolCall('Run the build');
    await call.locator('.tool-row').click();
    // The payload field is picked out of the raw input and shown as a
    // block, ahead of the content.
    await expect(call.locator('.input-key')).toHaveText('command');
    await expect(call.locator('.input-text')).toHaveText('npm run build');
    await expect(call.locator('.text-body')).toHaveText('built in 3s');
    // The whole raw input is still one click away; with content reported,
    // the raw output is not shown.
    await expect(call.locator('details.raw', { hasText: 'raw input' })).toBeVisible();
    await expect(call.locator('details.raw', { hasText: 'raw output' })).toHaveCount(0);
    await call.locator('details.raw summary', { hasText: 'raw input' }).click();
    await expect(call.locator('details.raw', { hasText: 'raw input' })).toContainText(
      '"cwd": "/home/user/agent-mission-control"',
    );
    await settled(page, agent);
  });

  test('a call without content still shows its command and its raws as JSON', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_raw',
      title: 'Opaque call',
      name: 'opaque',
      kind: 'other',
      status: 'completed',
      rawInput: { command: 'npm run build' },
      rawOutput: { exit: 0 },
    });
    const call = transcript.toolCall('Opaque call');
    await call.locator('.tool-row').click();
    await expect(call.locator('.input-key')).toHaveText('command');
    await expect(call.locator('.input-text')).toHaveText('npm run build');
    await expect(call.locator('details.raw', { hasText: 'raw input' })).toBeVisible();
    await expect(call.locator('details.raw', { hasText: 'raw output' })).toBeVisible();
    await call.locator('details.raw summary', { hasText: 'raw input' }).click();
    await expect(call.locator('details.raw', { hasText: 'raw input' })).toContainText(
      '"command": "npm run build"',
    );

    // No content and no raws: the call says so instead of showing nothing.
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_bare',
      title: 'Silent call',
      name: 'silent',
      kind: 'other',
      status: 'completed',
    });
    const bare = transcript.toolCall('Silent call');
    await bare.locator('.tool-row').click();
    await expect(bare.locator('.tool-body')).toContainText('No content reported.');
    await settled(page, agent);
  });

  test('a raw input without a field to pick shows as JSON only, a plain string as itself', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    // No field the picker knows: JSON only, beside the content.
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_files',
      title: 'Look at files',
      name: 'look',
      kind: 'other',
      status: 'completed',
      rawInput: { files: ['one.txt', 'two.txt'] },
      content: [{ type: 'content', content: { type: 'text', text: 'two files' } }],
    });
    const files = transcript.toolCall('Look at files');
    await files.locator('.tool-row').click();
    await expect(files.locator('.tool-input')).toHaveCount(0);
    await expect(files.locator('.text-body')).toHaveText('two files');
    await expect(files.locator('details.raw', { hasText: 'raw input' })).toBeVisible();

    // A plain string input is the command itself.
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_str',
      title: 'Lint it',
      name: 'lint',
      kind: 'execute',
      status: 'completed',
      rawInput: 'npm run lint',
      content: [{ type: 'content', content: { type: 'text', text: 'clean' } }],
    });
    const str = transcript.toolCall('Lint it');
    await str.locator('.tool-row').click();
    await expect(str.locator('.input-key')).toHaveText('input');
    await expect(str.locator('.input-text')).toHaveText('npm run lint');

    // An untitled call summarises from the code field, flattened to the
    // row's one line.
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_calc',
      name: 'calc',
      kind: 'execute',
      status: 'completed',
      rawInput: { code: 'const a = await go()\nreturn a' },
    });
    const calc = transcript.toolCall('calc');
    await expect(calc.locator('.tool-summary')).toHaveText('const a = await go() return a');
    await settled(page, agent);
  });

  test('a live tool call shows its duration, and a cancellable one can be stopped', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_watch',
      title: 'Watch the build',
      name: 'watch',
      kind: 'execute',
      status: 'in_progress',
    });
    const call = transcript.toolCall('Watch the build');
    // A live call runs: the spinner stands in for the status text.
    await expect(call.locator('.spinner')).toBeVisible();
    await page.waitForTimeout(1_100);
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_watch',
      status: 'completed',
    });
    // Live timings were observed: the duration shows (history has none).
    await expect(call.locator('.tool-time')).toHaveText(/s$/);

    // The cancellable call offers Stop, and the agent reports it cancelled.
    const mark = agent.log.mark();
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_stopme',
      title: 'Long build',
      name: 'build',
      kind: 'execute',
      status: 'in_progress',
      capabilities: { cancel: {} },
    });
    const cancelled = transcript.toolCall('Long build');
    // `exact`: the row's own accessible name absorbs every label inside it.
    const stop = cancelled.getByRole('button', { name: 'Cancel tool call', exact: true });
    await expect(stop).toBeVisible();
    await stop.click();
    await settled(page, agent);
    expect(agent.log.count('tool_call/cancel', mark)).toBe(1);
    await expect(cancelled).toHaveClass(/cancelled/);
    await expect(cancelled.getByRole('img', { name: 'cancelled' })).toBeVisible();
    await settled(page, agent);
  });

  test('failed and unknown tool call statuses read as their own icons', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_boom',
      title: 'Explode',
      name: 'explode',
      kind: 'execute',
      status: 'failed',
    });
    const failed = transcript.toolCall('Explode');
    await expect(failed.getByRole('img', { name: 'failed' })).toBeVisible();
    await expect(failed).toHaveClass(/failed/);
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_hmm',
      title: 'Ponder',
      name: 'ponder',
      kind: 'think',
      status: 'paused',
    });
    const paused = transcript.toolCall('Ponder');
    await expect(paused.locator('.tool-status')).toHaveText('paused');
    agent.push(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_hmm',
      status: 'quantum',
    });
    // An unknown status is treated as in progress: the spinner again.
    await expect(transcript.toolCall('Ponder').locator('.spinner')).toBeVisible();
    await settled(page, agent);
  });

  test('updates this UI does not recognise are kept and shown generically', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    agent.push(sessionId, {
      sessionUpdate: 'session_message',
      messageId: 'm1',
      body: 'a message shaped for another client',
    });
    const unknown = page.locator('app-unknown-entity');
    await expect(unknown).toHaveCount(1);
    // A session-directed message reads by its own name, not as junk.
    await expect(unknown).toContainText('message from another session');
    await expect(unknown.locator('app-code-block').first()).toContainText('another client');

    // A sessionUpdate nobody knows arrives as its own unknown entity.
    agent.push(sessionId, {
      sessionUpdate: 'warp_jump',
      destination: 'proxima',
    });
    await expect(page.locator('app-unknown-entity')).toHaveCount(2);
    const junk = unknown.last();
    await expect(junk).toContainText('unrecognized update');
    await expect(junk).toContainText('warp_jump');
    await settled(page, agent);
  });
});

for (const profile of ['v1', 'v2'] as const) {
  test(`draft token usage is ignored on ${profile}`, async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile });
    const { sessionId } = await currentSession(page);

    agent.push(sessionId, {
      sessionUpdate: 'token_usage',
      usage: { totalTokens: 10_413, inputTokens: 10_399, outputTokens: 14 },
    });
    agent.push(sessionId, {
      sessionUpdate: 'usage_update',
      used: 100_000,
      size: 200_000,
    });
    await expect(new SessionPage(page).usageMeter).toHaveAttribute('aria-valuenow', '50');
    expect(await page.locator('app-unknown-entity').count()).toBe(0);
    await settled(page, agent);
  });
}

/**
 * The same wire semantics through the v1 adapter, for the translation branches
 * that only exist there (`normalizeV1Commands`, the v1 config-option state,
 * markdown plans, compaction, notices). The user-visible assertions match the
 * v2 ones above: a difference between the two is an adapter bug.
 */
test.describe('wire semantics (v1)', () => {
  const profile = 'v1';

  test.beforeEach(async ({ page, agent }) => {
    await seed(page, agent, { connections: [{ profile }] });
    await page.goto('/');
    await openSeededSession(page, agent, { profile });
  });

  test('an available_commands_update mid-session offers the commands in the popover', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const session = new SessionPage(page);
    // The v1 agent sent no commands with the load: the popover starts empty.
    await session.composer.type('/');
    await expect(session.composer.slashOption('init')).toHaveCount(0);
    agent.push(sessionId, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'deploy', description: 'Ship the release' }],
    });
    await expect(session.composer.slashOption('deploy')).toContainText('Ship the release');
    await settled(page, agent);
  });

  test('a config_option_update mid-session replaces the config bar, but v1 modes persist', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    agent.push(sessionId, {
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          configId: 'fresh',
          id: 'fresh',
          name: 'Fresh',
          category: 'model',
          type: 'select',
          currentValue: 'a',
          options: [
            { value: 'a', name: 'A' },
            { value: 'b', name: 'B' },
          ],
        },
      ],
    });
    const fresh = picker(page).pill(/^Fresh:/);
    await expect(fresh).toHaveText(/A/);
    // v1 modes are session state, not config options: replacing the option
    // list does not withdraw the mode control.
    await expect(picker(page).pill(/^Mode:/)).toBeVisible();
    await settled(page, agent);
  });

  test('a markdown plan renders its document, and an item plan its entries', async ({
    page,
    agent,
  }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'markdown',
        planId: 'default',
        content: '## Approach\n\nRead the failing test first.',
        path: '/home/user/plan.md',
      },
    });
    await expect(transcript.planPanel.locator('.plan-body')).toContainText('Approach');
    await expect(transcript.planPanel.locator('app-markdown h2')).toHaveText('Approach');
    agent.push(sessionId, {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: 'tasks',
        entries: [{ content: 'Task one', priority: 'low', status: 'pending' }],
      },
    });
    await transcript.planPanel.locator('.tab', { hasText: 'tasks' }).click();
    await expect(transcript.planPanel.locator('.plan-body')).toContainText('Task one');
    await settled(page, agent);
  });

  test('a compaction reports its status and summary', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const head = page.locator('app-compaction-entity .comp-head');
    agent.push(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cp1',
      status: 'in_progress',
    });
    await expect(head).toContainText('Context compacted');
    agent.push(sessionId, {
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'cp1',
      content: { type: 'text', text: 'The failing auth test was fixed.' },
    });
    await head.click();
    await expect(page.locator('app-compaction-entity .comp-body')).toContainText(
      'The failing auth test was fixed.',
    );
    agent.push(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cp1',
      status: 'completed',
    });
    await expect(head.locator('.badge.muted')).toHaveCount(0);
    await settled(page, agent);
  });

  test('a notice renders by severity', async ({ page, agent }) => {
    const { sessionId } = await currentSession(page);
    const transcript = new Transcript(page);
    agent.push(sessionId, {
      sessionUpdate: 'notice',
      severity: 'warning',
      title: 'Approaching the context limit',
      description: 'The conversation is 80% of the window.',
    });
    const warning = transcript.notice('Approaching the context limit');
    await expect(warning).toBeVisible();
    await expect(warning).toHaveClass(/warning/);
    await settled(page, agent);
  });
});

/** The open session's id and cwd, read back from the URL. */
async function currentSession(page: Page): Promise<{ sessionId: string; cwd: string }> {
  const href = await page.evaluate(() => location.href);
  const url = new URL(href);
  const sessionId = url.pathname.match(/\/s\/([^/]+)/)?.[1] ?? '';
  const cwd = decodeURIComponent(url.pathname.match(/\/d\/([^/]+)\/s\//)?.[1] ?? '');
  if (!sessionId) throw new Error('no session is open');
  return { sessionId, cwd };
}
