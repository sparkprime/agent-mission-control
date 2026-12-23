import type { Locator, Page } from '@playwright/test';

/**
 * The rail: the connection → project → session tree. `expand()` on a
 * connection or project is idempotent, so specs and flows need not know
 * whether a seed already opened it.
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

  /** The row's expand/collapse chevron (the connection name links away). */
  get expandButton(): Locator {
    return this.row.locator('button.chevron');
  }

  /** Expand the connection row (idempotent: a seeded-expanded row stays open). */
  async expand(): Promise<void> {
    const expanded = await this.section.getAttribute('aria-expanded');
    if (expanded === 'true') return;
    await this.expandButton.click();
    await this.section.waitFor({ state: 'attached' });
  }

  /** The connection-name link: opens the browse pane, never a new session. */
  get nameLink(): Locator {
    return this.row.locator('a.conn-name');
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
    const label = await this.expandButton.getAttribute('aria-label');
    if (label === 'Collapse project') return;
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

  get labelLink(): Locator {
    return this.node.locator('a.proj-label');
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
}
