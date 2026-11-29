import type { Locator, Page } from '@playwright/test';
import type { FakeAgentServer } from '../fake-agent/server';
import type { Profile } from '../fake-agent/wire';
import { Rail } from './rail';
import { SessionPage } from './session';

/**
 * Multi-region flows, built only from page-object actions plus the waits for
 * user-visible state that make the sequence robust.
 */

export interface OpenedSession {
  sessionId: string;
  connectionId: string;
  cwd: string;
  connectionName: string;
}

/**
 * Open a seeded session (default 'Fix auth bug' on the `v2` connection) by
 * clicking its rail row, wherever in the seeded projects it sits: a real
 * navigation on a real link. Returns the ids parsed from the row's href.
 */
export async function openSeededSession(
  page: Page,
  agent: FakeAgentServer,
  options: {
    profile?: Profile;
    connectionName?: string;
    project?: string;
    title?: string;
    /** The open is expected to fail: wait for the error pane, not the composer. */
    expectError?: boolean;
  } = {},
): Promise<OpenedSession> {
  const profile = options.profile ?? 'v2';
  const connectionName = options.connectionName ?? `fake-${profile}`;
  const title = options.title ?? 'Fix auth bug';
  const rail = new Rail(page);
  const conn = rail.connection(connectionName);
  await conn.expand();
  // Expand every project and find the row by its title (locate by what a
  // user sees) — the seeded sessions are spread over three projects. Wait
  // for the projects to render (their rows load after the list round trip),
  // then scan with `count()` (no auto-wait): a miss costs one poll, not a
  // timeout.
  const projectNodes = conn.section.locator('div.proj-row');
  await projectNodes.first().waitFor({ state: 'visible' });
  let row: Locator | null = null;
  let href: string | null = null;
  const scanDeadline = Date.now() + 10_000;
  while (!href && Date.now() < scanDeadline) {
    // Each expand fills its rows asynchronously, so rescan until the row shows.
    const projectCount = await projectNodes.count();
    for (let i = 0; i < projectCount && !href; i++) {
      const projectLabel = await projectNodes.nth(i).locator('a.proj-label').innerText();
      const node = conn.project(projectLabel);
      await node.expand();
      const candidate = node.sessions.locator('a.session-row').filter({ hasText: title }).first();
      if ((await candidate.count()) > 0) {
        href = await candidate.getAttribute('href');
        row = candidate;
      }
    }
    if (!href) await page.waitForTimeout(200);
  }
  if (!href || !row) throw new Error(`no rail row found for session '${title}'`);
  void agent;
  const sessionId = href.match(/\/s\/([^/?]+)/)?.[1] ?? '';
  const connectionId = href.match(/\/c\/([^/]+)/)?.[1] ?? '';
  // The row's href is the session's full address: the `cwd` sits percent-
  // encoded in the `d/` segment.
  const cwd = decodeURIComponent(href.match(/\/d\/([^/]+)/)?.[1] ?? '');
  await row.click();
  const session = new SessionPage(page);
  if (options.expectError) {
    await session.errorPane.waitFor({ state: 'visible' });
  } else {
    await session.composer.textarea.waitFor({ state: 'visible' });
  }
  return { sessionId, connectionId, cwd, connectionName };
}
