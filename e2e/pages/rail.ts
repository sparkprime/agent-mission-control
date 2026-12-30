import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The rail: the connection → folder → project → session tree. `expand()` on a
 * connection or project is idempotent — it also opens every folder row of
 * the connection — so specs and flows need not know whether a seed already
 * opened it.
 */

export class RailConnection {
  readonly row: Locator;

  constructor(
    private readonly page: Page,
    readonly name: string,
  ) {
    this.row = page.locator('div.conn-row').filter({ hasText: name });
  }

  /** The connection's whole rail section (rows plus expanded content). */
  get section(): Locator {
    return this.row.locator('xpath=ancestor::section[contains(@class,"conn")][1]');
  }

  /** The connection row’s expand/collapse button. */
  get expandButton(): Locator {
    return this.row.locator('button.connection-toggle');
  }

  /**
   * Expand the connection row (idempotent: a seeded-expanded row stays
   * open) and then every folder row beneath it, so every project row
   * directly under a folder is reachable; a project nested under another
   * project waits behind that project's own chevron, so expand the parent
   * first. Folder rows appear with the listing, so
   * while it loads the loop waits on the "Loading sessions" row instead of
   * concluding the tree is open.
   */
  async expand(): Promise<void> {
    const expanded = await this.section.getAttribute('aria-expanded');
    if (expanded !== 'true') {
      await this.expandButton.click();
      await this.section.waitFor({ state: 'attached' });
    }
    // Folder rows appear with the listing, so wait the listing out: rows
    // arriving is the answer, and so is a loading row that came and went
    // without any (an empty or failed list renders no folder at all). Each
    // click waits for the row's state to flip before the next, so a slow
    // re-render cannot make the loop click one row twice, and everything is
    // bounded, so a stuck row fails fast instead of hanging the test.
    const rows = this.section.locator('button.folder-row, div.proj-row');
    const loading = this.section.getByText('Loading sessions');
    const deadline = Date.now() + 15_000;
    let sawLoading = false;
    while (Date.now() < deadline) {
      const collapsed = this.section.locator('button.folder-row[aria-expanded="false"]');
      if ((await collapsed.count()) > 0) {
        const toggle = collapsed.first();
        await toggle.click({ timeout: 2_000 }).catch(() => {});
        await expect(toggle)
          .toHaveAttribute('aria-expanded', 'true', { timeout: 2_000 })
          .catch(() => {});
        continue;
      }
      if ((await rows.count()) > 0) break;
      if ((await loading.count()) > 0) sawLoading = true;
      else if (sawLoading) break;
      await this.page.waitForTimeout(50);
    }
  }

  /** A folder row by its label, as the rail shows it (a compact chain shows its whole path). */
  folderRow(label: string): Locator {
    return this.section.locator('button.folder-row').filter({ hasText: label }).first();
  }

  /** The visible name inside the connection toggle. */
  get nameLabel(): Locator {
    return this.row.locator('.conn-name');
  }

  get statusText(): Locator {
    return this.row.locator('.agent-name');
  }

  get errorPane(): Locator {
    return this.section.locator('.conn-error');
  }

  get reconnectButton(): Locator {
    return this.errorPane.getByRole('button', { name: 'Reconnect' });
  }

  /** The "open the server's page" link, offered when a failure may be an unaccepted certificate. */
  get trustLink(): Locator {
    return this.errorPane.getByRole('link', { name: /Open the server's page/ });
  }

  get enableButton(): Locator {
    return this.section.getByRole('button', { name: 'Enable' });
  }

  get disabledPane(): Locator {
    return this.section.locator('.conn-status').filter({ hasText: 'Connection disabled' });
  }

  get actionsButton(): Locator {
    return this.row.getByRole('button', { name: 'Connection actions' });
  }

  project(label: string): RailProject {
    return new RailProject(this.page, this.section, label);
  }

  get newSessionInButton(): Locator {
    return this.section.getByRole('button', { name: 'New session in…' });
  }

  get loadingIndicator(): Locator {
    return this.section.locator('.conn-status').filter({ hasText: 'Loading sessions' });
  }

  sessionRow(title: string): Locator {
    return this.section.locator('a.session-row').filter({ hasText: title });
  }
}

export class RailProject {
  readonly node: Locator;

  constructor(
    private readonly page: Page,
    parent: Locator,
    readonly label: string,
  ) {
    this.node = parent.locator('div.proj-row').filter({ hasText: label }).first();
  }

  get expandButton(): Locator {
    return this.node.getByRole('button', { name: /Expand project|Collapse project/ });
  }

  /** Expand the project node (idempotent: an open project stays open). */
  async expand(): Promise<void> {
    if ((await this.expandButton.getAttribute('aria-expanded')) === 'true') return;
    await this.expandButton.click();
  }

  get sessions(): Locator {
    return this.node.locator('xpath=following-sibling::div[contains(@class,"sessions")][1]');
  }

  sessionRow(title: string): Locator {
    return this.sessions.locator('a.session-row').filter({ hasText: title });
  }

  /** The row's "more" button. */
  sessionActions(title: string): Locator {
    return this.sessions.getByRole('button', { name: `Actions for ${title}` });
  }

  /** Root rows only — a subagent child never renders as one. */
  get rootRows(): Locator {
    return this.sessions.locator(':scope > .session-item > a.session-row');
  }

  /** A nested subagent child row, by its visible title. */
  childRow(title: string): Locator {
    return this.sessions.locator('.child-rows a.session-row').filter({ hasText: title });
  }

  /** The root row's chevron that expands or collapses its subagent children. */
  childrenToggle(parentTitle: string): Locator {
    return this.sessions
      .locator(':scope > .session-item')
      .filter({ hasText: parentTitle })
      .getByRole('button', { name: /subagents/ });
  }

  /** Expand the parent's subagent children (idempotent: an open group stays open). */
  async expandChildren(parentTitle: string): Promise<void> {
    const toggle = this.childrenToggle(parentTitle);
    if ((await toggle.getAttribute('aria-label')) === 'Collapse subagents') return;
    await toggle.click();
  }

  /** The preview's "Show all (…) sessions" reveal. */
  get showAll(): Locator {
    return this.sessions.getByRole('button', { name: /Show all( \d+)? sessions/ });
  }

  /** The project-level "Show older". */
  get showOlder(): Locator {
    return this.sessions.getByRole('button', { name: 'Show older' });
  }

  get newSessionLink(): Locator {
    return this.node.getByRole('link', { name: 'New session in this project' });
  }

  get labelText(): Locator {
    return this.node.locator('.proj-label');
  }
}

export class Rail {
  constructor(readonly page: Page) {}

  get tree(): Locator {
    return this.page.getByRole('tree', { name: 'Sessions' });
  }

  connection(name: string): RailConnection {
    return new RailConnection(this.page, name);
  }

  /** The settings link in the shell's brand row. */
  get settingsLink(): Locator {
    return this.page.getByRole('link', { name: 'Settings' });
  }

  /** The brand in the shell's brand row: the one in-app link to the home page. */
  get brandLink(): Locator {
    return this.page.getByRole('link', { name: 'Mission Control' });
  }
}
