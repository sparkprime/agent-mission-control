import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Rail } from '../pages/rail';
import { SessionPage, Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';
import { menu } from '../pages/menu';

/**
 * Subagents: a child session is announced by its parent and nests under
 * it in the rail; the child's view is read-only, with `session/cancel` its
 * one permitted control. Both real harness behaviours are covered: the
 * spec-conformant announcement (`subagent_update`, the child absent from
 * `session/list`) and the opencode-style child (a normal listed session whose
 * id the parent's `subagent` tool call records, streaming through the agent's
 * own child-session envelope).
 */

/** The load/resume method the profile uses to open a session with replay. */
const openMethod = (profile: 'v1' | 'v2') => (profile === 'v2' ? 'session/resume' : 'session/load');

for (const profile of ['v2', 'v1'] as const) {
  test.describe(`announced subagents (${profile})`, () => {
    test('an announced child nests under its parent and opens read-only', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const rail = new Rail(page);
      const project = rail.connection(`fake-${profile}`).project('agent-mission-control');

      // The delegation turn announces the child while the parent works. The
      // group is collapsed until expanded: the parent row gains the chevron.
      await session.composer.send_('use a subagent to scout the failing test');
      const toggle = project.childrenToggle('Fix auth bug');
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-label', 'Expand subagents');
      await expect(project.sessionRow('Fix auth bug')).toHaveAttribute('aria-expanded', 'false');
      await expect(project.childRow('Scout the failing test')).toBeHidden();
      await project.expandChildren('Fix auth bug');
      await expect(project.sessionRow('Fix auth bug')).toHaveAttribute('aria-expanded', 'true');
      // Nested, never a root row: `session/list` does not return children, so
      // the row exists only through the association.
      await expect(project.childRow('Scout the failing test')).toBeVisible();
      await expect(project.rootRows.filter({ hasText: 'Scout the failing test' })).toHaveCount(0);
      await expect(project.childRow('Scout the failing test').locator('.spinner')).toBeVisible();

      // The parent's transcript carries the announcement as a subagent card.
      await expect(
        page.locator('app-subagent-entity .name').filter({ hasText: 'Scout the failing test' }),
      ).toBeVisible();

      // Opening the child sends no load or resume
      // and no `session/list` paging — the view attaches to what arrived.
      const mark = agent.log.mark();
      await project.childRow('Scout the failing test').click();
      await expect(session.composer.textarea).toBeDisabled();
      await expect(session.composer.disabledNote).toHaveText(
        /subagent session.*through its parent/,
      );
      expect(agent.log.count(openMethod(profile), mark)).toBe(0);
      expect(agent.log.count('session/list', mark)).toBe(0);

      // The child's history arrived by announcement: its turn is there (the
      // thought body follows the collapse preference, so expand it).
      const childThought = page.locator('app-thought-entity .thought-head');
      await expect(childThought).toBeVisible();
      await childThought.click();
      await expect(page.locator('app-thought-entity .thought-body')).toContainText('Scouting');
      await expect(session.crumb('Scout the failing test')).toBeVisible();

      // Cancel is the one permitted control (the capability is advertised).
      await expect(session.composer.stop).toBeEnabled();
      const cancelMark = agent.log.mark();
      await session.composer.stop.click();
      expect(agent.log.count('session/cancel', cancelMark)).toBe(1);
      await expect(session.activityPill).toHaveText(/cancelled/i, { useInnerText: true });

      await settled(page, agent);
    });

    test('a subagent row cannot be deleted from its menu', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const project = new Rail(page).connection(`fake-${profile}`).project('agent-mission-control');
      await session.composer.send_('use a subagent to scout the failing test');
      await project.expandChildren('Fix auth bug');
      await expect(project.childRow('Scout the failing test')).toBeVisible();
      await project.childRow('Scout the failing test').hover();
      await project.sessionActions('Scout the failing test').click();
      await expect(menu(page).item('Delete')).toBeDisabled();
      await expect(menu(page).item('Open in new tab')).toBeEnabled();
      await settled(page, agent);
    });

    test('a grandchild announced in replayed history is not confirmed live', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const rail = new Rail(page);
      const project = rail.connection(`fake-${profile}`).project('agent-mission-control');

      await session.composer.send_('use a subagent to scout the failing test');
      await project.expandChildren('Fix auth bug');
      const childRow = project.childRow('Scout the failing test');
      await expect(childRow).toBeVisible();
      const childHref = await childRow.getAttribute('href');
      const childId = childHref?.match(/\/s\/([^/?]+)/)?.[1] ?? '';

      // The child announces a child of its own. Heard live, it is confirmed
      // running and cancellable, and the grandchild can be stopped.
      expect(agent.announceGrandchild(childId, 'Dig into the token check')).not.toBeNull();
      const openGrandchild = async () => {
        await childRow.click();
        const card = page.locator('app-subagent-entity').filter({ hasText: 'Dig into the token' });
        await expect(card).toBeVisible();
        await card.getByRole('link', { name: 'Open subagent session' }).click();
        await expect(session.crumb('Dig into the token check')).toBeVisible();
      };
      await openGrandchild();
      await expect(session.composer.stop).toBeEnabled();

      // Opening the parent again replays the announcement, which is history:
      // the grandchild is nested as before but nothing confirms it is running.
      // The parent itself is still delegating — its turn is in flight — and a
      // reopened model starts from that truth: a v1 agent that cannot queue
      // explains why its composer is closed for the duration.
      await project.sessionRow('Fix auth bug').click();
      if (profile === 'v1') {
        await expect(session.composer.disabledNote).toHaveText(
          /cannot receive a prompt while it is working/,
        );
      } else {
        await expect(session.composer.textarea).toBeEnabled();
      }
      await openGrandchild();
      await expect(session.composer.stop).toHaveCount(0);
      await settled(page, agent);
    });

    test('a reload restores the nesting from replayed announcements', async ({
      page,
      agent,
      allow,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const rail = new Rail(page);
      const project = rail.connection(`fake-${profile}`).project('agent-mission-control');

      await session.composer.send_('use a subagent to scout the failing test');
      await project.expandChildren('Fix auth bug');
      await expect(project.childRow('Scout the failing test')).toBeVisible();

      // The reload closes the app's socket before the new page reconnects.
      allow.socketClose();
      await page.reload();
      // The parent is the open session, so the reload re-opens it: its replay
      // re-derives the recorded announcements without any live traffic, and
      // the tab's expansion of the group outlives the reload with it.
      await expect(project.childRow('Scout the failing test')).toBeVisible();
      await expect(project.rootRows.filter({ hasText: 'Scout the failing test' })).toHaveCount(0);

      // The child opens read-only again — still no load or resume for it.
      const mark = agent.log.mark();
      await project.childRow('Scout the failing test').click();
      await expect(session.composer.textarea).toBeDisabled();
      expect(agent.log.count(openMethod(profile), mark)).toBe(0);
      expect(agent.log.count('session/list', mark)).toBe(0);
      await settled(page, agent);
    });

    test('a reload into the child keeps it nested and read-only from the cache', async ({
      page,
      agent,
      allow,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const opened = await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const rail = new Rail(page);
      const project = rail.connection(`fake-${profile}`).project('agent-mission-control');

      await session.composer.send_('use a subagent to scout the failing test');
      await project.expandChildren('Fix auth bug');
      await expect(project.childRow('Scout the failing test')).toBeVisible();

      // The child becomes the open session…
      await project.childRow('Scout the failing test').click();
      await expect(session.composer.textarea).toBeDisabled();
      // …so the reload re-opens the CHILD, never the parent. The parent's
      // replay is what taught the app the association; without a cache the
      // reload would strand the child back at the top level, writable.
      allow.socketClose();
      const reloadMark = agent.log.mark();
      await page.reload();
      const projectAfter = new Rail(page)
        .connection(`fake-${profile}`)
        .project('agent-mission-control');
      await expect(projectAfter.childRow('Scout the failing test')).toBeVisible();
      await expect(projectAfter.rootRows.filter({ hasText: 'Scout the failing test' })).toHaveCount(
        0,
      );
      await expect(
        projectAfter.childRow('Scout the failing test').locator('.spinner'),
      ).toBeHidden();

      // Opening it again is still the passive, read-only child view.
      await projectAfter.childRow('Scout the failing test').click();
      await expect(session.composer.textarea).toBeDisabled();
      await expect(session.composer.disabledNote).toHaveText(
        /subagent session.*through its parent/,
      );
      // No load or resume was sent for the parent *or* the child after the
      // reload: the association came from the cache, not a request, and an
      // announced child has no loadable history of its own.
      const childHref = await projectAfter.childRow('Scout the failing test').getAttribute('href');
      const childId = childHref?.match(/\/s\/([^/?]+)/)?.[1] ?? '';
      const opens = agent.log
        .entries()
        .filter(
          (e) =>
            e.dir === 'in' &&
            e.seq > reloadMark &&
            (e.method === 'session/load' || e.method === 'session/resume') &&
            ((e.params as { sessionId?: string })?.sessionId === opened.sessionId ||
              (e.params as { sessionId?: string })?.sessionId === childId),
        );
      expect(opens.length).toBe(0);
      await settled(page, agent);
    });

    test('a collapsed group folds its running child onto the parent row', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const project = new Rail(page).connection(`fake-${profile}`).project('agent-mission-control');

      // A background subagent: the parent's turn ends, the child keeps running.
      await session.composer.send_('use a background subagent to scout the failing test');
      await expect(session.activityPill).toHaveText(/Ended/);

      // The group is collapsed, so the child's activity surfaces on the
      // parent's row — the only place a hidden child's work is visible.
      const parentRow = project.sessionRow('Fix auth bug');
      await expect(parentRow.locator('.spinner')).toBeVisible();
      await project.expandChildren('Fix auth bug');
      const childRow = project.childRow('Scout the failing test');
      await expect(childRow.locator('.spinner')).toBeVisible();
      await expect(parentRow.locator('.spinner')).toBeHidden();

      // Collapsing folds the running child back onto the parent row.
      await project.childrenToggle('Fix auth bug').click();
      await expect(childRow).toBeHidden();
      await expect(parentRow.locator('.spinner')).toBeVisible();

      // The run ends through the child's view, and the fold clears from the
      // parent row, collapsed as it is.
      await project.expandChildren('Fix auth bug');
      await childRow.click();
      await expect(session.composer.stop).toBeEnabled();
      await session.composer.stop.click();
      await project.childrenToggle('Fix auth bug').click();
      await expect(parentRow.locator('.spinner')).toBeHidden();
      await settled(page, agent);
    });

    test('a collapsed group folds a child waiting on input onto the parent row', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const project = new Rail(page).connection(`fake-${profile}`).project('agent-mission-control');

      // The background child's work comes to wait on a request, the wire
      // state of a subagent the user must answer through its parent.
      await session.composer.send_('use a background subagent to scout the failing test');
      await expect(session.activityPill).toHaveText(/Ended/);
      await project.expandChildren('Fix auth bug');
      const childRow = project.childRow('Scout the failing test');
      const childId = (await childRow.getAttribute('href'))?.match(/\/s\/([^/?]+)/)?.[1] ?? '';
      agent.childRequiresInput(childId);
      const parentRow = project.sessionRow('Fix auth bug');
      await expect(childRow.locator('.attention')).toBeVisible();
      await expect(parentRow.locator('.attention')).toHaveCount(0);

      // Collapsed, the child's request surfaces on the parent's row.
      await project.childrenToggle('Fix auth bug').click();
      await expect(childRow).toBeHidden();
      await expect(parentRow.locator('.attention')).toBeVisible();

      // The run ends through the child's view, and the dot leaves with it.
      await project.expandChildren('Fix auth bug');
      await childRow.click();
      await expect(session.composer.stop).toBeEnabled();
      await session.composer.stop.click();
      await project.childrenToggle('Fix auth bug').click();
      await expect(parentRow.locator('.attention')).toHaveCount(0);
      await settled(page, agent);
    });

    test('opening a child from its card reveals the group once, and collapsing sticks', async ({
      page,
      agent,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const project = new Rail(page).connection(`fake-${profile}`).project('agent-mission-control');

      // The group is collapsed, so the child is opened from the parent's
      // transcript, not the rail.
      await session.composer.send_('use a subagent to scout the failing test');
      const card = page
        .locator('app-subagent-entity')
        .filter({ hasText: 'Scout the failing test' });
      await expect(card).toBeVisible();
      await expect(project.childRow('Scout the failing test')).toBeHidden();
      await card.getByRole('link', { name: 'Open subagent session' }).click();
      await expect(session.crumb('Scout the failing test')).toBeVisible();

      // The rail revealed the arrival: the group expanded once.
      await expect(project.childRow('Scout the failing test')).toBeVisible();
      await expect(project.childrenToggle('Fix auth bug')).toHaveAttribute(
        'aria-label',
        'Collapse subagents',
      );

      // The reveal pins nothing: collapsing sticks for the open child's own group.
      await project.childrenToggle('Fix auth bug').click();
      await expect(project.childRow('Scout the failing test')).toBeHidden();
      await expect(project.sessionRow('Fix auth bug')).toHaveAttribute('aria-expanded', 'false');

      // The child is still the open session, undisturbed by the collapse.
      await expect(session.crumb('Scout the failing test')).toBeVisible();
      await expect(session.composer.stop).toBeEnabled();

      // End the child's run so the turn settles inside the suite's deadline.
      await session.composer.stop.click();
      await settled(page, agent);
    });
  });
}

for (const profile of ['v1', 'v2'] as const) {
  test.describe(`opencode-style subagents (${profile})`, () => {
    test('an existing session mentioned in a lookup stays writable', async ({ page, agent }) => {
      const cwd = '/home/user/agent-mission-control';
      const title = 'Independent session';
      agent.addSessions(profile, [{ cwd, title }]);
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const parent = await openSeededSession(page, agent, { profile });
      const project = new Rail(page).connection(`fake-${profile}`).project('agent-mission-control');
      const independent = project.rootRows.filter({ hasText: title });
      const href = await independent.getAttribute('href');
      const sessionId = href?.match(/\/s\/([^/?]+)/)?.[1];
      expect(sessionId).toBeTruthy();

      agent.push(parent.sessionId, {
        sessionUpdate: profile === 'v2' ? 'tool_call_update' : 'tool_call',
        toolCallId: 'call_lookup',
        name: 'execute',
        title: 'Look up session',
        status: 'pending',
      });
      agent.push(parent.sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_lookup',
        status: 'completed',
        rawOutput: { session: { sessionID: sessionId } },
      });
      const session = new SessionPage(page);
      await expect(new Transcript(page).toolCallRow('Look up session')).toBeVisible();
      await independent.click();
      await expect(session.composer.textarea).toBeEnabled();
      await settled(page, agent);
    });

    test('a delegated child nests by inference and stays loadable', async ({ page, agent }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const rail = new Rail(page);
      const project = rail.connection(`fake-${profile}`).project('agent-mission-control');

      // The delegation records the child id in the tool call and streams the
      // child through the agent's own envelope; the child is a normal listed
      // session to its agent.
      await session.composer.send_('delegate the test scouting to another session');
      await project.expandChildren('Fix auth bug');
      await expect(project.childRow('Scout the failing test')).toBeVisible();
      await expect(project.rootRows.filter({ hasText: 'Scout the failing test' })).toHaveCount(0);

      // Opening it is a normal load (the child is no announced, restricted
      // session): the child's own history replays into the view.
      const mark = agent.log.mark();
      await project.childRow('Scout the failing test').click();
      await expect(session.composer.textarea).toBeDisabled();
      await expect(session.composer.disabledNote).toHaveText(
        /subagent session.*through its parent/,
      );
      expect(agent.log.count(openMethod(profile), mark)).toBe(1);
      const childThought = page.locator('app-thought-entity .thought-head');
      await expect(childThought).toBeVisible();
      await childThought.click();
      await expect(page.locator('app-thought-entity .thought-body')).toContainText('Scouting');

      // No cancel capability was ever announced for it: no Stop control.
      await expect(session.composer.stop).toBeHidden();

      await settled(page, agent);
    });

    test('a reload re-infers the nesting from the replayed tool call', async ({
      page,
      agent,
      allow,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      await session.composer.send_('delegate the test scouting to another session');
      const rail = new Rail(page);
      const project = rail.connection(`fake-${profile}`).project('agent-mission-control');
      await project.expandChildren('Fix auth bug');
      await expect(project.childRow('Scout the failing test')).toBeVisible();

      // The envelope notifications are live-only; the replay carries only the
      // tool call — whose recorded output is the inference source.
      allow.socketClose();
      await page.reload();
      await expect(project.childRow('Scout the failing test')).toBeVisible();
      await expect(project.rootRows.filter({ hasText: 'Scout the failing test' })).toHaveCount(0);
      await settled(page, agent);
    });

    test('a reload into the child keeps it nested and read-only from the cache', async ({
      page,
      agent,
      allow,
    }) => {
      await seed(page, agent, { connections: [{ profile }] });
      await page.goto('/');
      const opened = await openSeededSession(page, agent, { profile });
      const session = new SessionPage(page);
      const rail = new Rail(page);
      const project = rail.connection(`fake-${profile}`).project('agent-mission-control');

      await session.composer.send_('delegate the test scouting to another session');
      await project.expandChildren('Fix auth bug');
      await expect(project.childRow('Scout the failing test')).toBeVisible();

      // The child becomes the open session…
      const childMark = agent.log.mark();
      await project.childRow('Scout the failing test').click();
      await expect(session.composer.textarea).toBeDisabled();
      expect(agent.log.count(openMethod(profile), childMark)).toBe(1); // the child loads
      // …so the reload re-opens the CHILD, never the parent. The inference
      // source lives in the parent's replay, which is not coming; the cached
      // association carries the nesting and the read-only gate alone.
      allow.socketClose();
      const reloadMark = agent.log.mark();
      await page.reload();
      const projectAfter = new Rail(page)
        .connection(`fake-${profile}`)
        .project('agent-mission-control');
      await expect(projectAfter.childRow('Scout the failing test')).toBeVisible();
      await expect(projectAfter.rootRows.filter({ hasText: 'Scout the failing test' })).toHaveCount(
        0,
      );
      // The reload re-opened the child itself: a normal load of its own
      // history (an envelope child is a normal session to its agent)…
      const childHref = await projectAfter.childRow('Scout the failing test').getAttribute('href');
      const childId = childHref?.match(/\/s\/([^/?]+)/)?.[1] ?? '';
      const childLoads = agent.log
        .entries()
        .filter(
          (e) =>
            e.dir === 'in' &&
            e.seq > reloadMark &&
            (e.method === 'session/load' || e.method === 'session/resume') &&
            (e.params as { sessionId?: string })?.sessionId === childId,
        );
      expect(childLoads.length).toBeGreaterThan(0);
      // …still read-only from the cached association, and the parent was
      // never opened: the association came from the cache, not a request.
      await projectAfter.childRow('Scout the failing test').click();
      await expect(session.composer.textarea).toBeDisabled();
      await expect(session.composer.disabledNote).toHaveText(
        /subagent session.*through its parent/,
      );
      const openedParents = agent.log
        .entries()
        .filter(
          (e) =>
            e.dir === 'in' &&
            e.seq > reloadMark &&
            (e.method === 'session/load' || e.method === 'session/resume') &&
            (e.params as { sessionId?: string })?.sessionId === opened.sessionId,
        );
      expect(openedParents.length).toBe(0);
      await settled(page, agent);
    });
  });
}
