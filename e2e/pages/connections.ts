import type { Locator, Page } from '@playwright/test';

/** The connections manager: the connection dialog and the per-connection cards with their Test matrix. */

export class ConnectionDialog {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.getByRole('dialog', { name: 'Connection' });
  }

  get nameField(): Locator {
    // By role, exact: the Backend select's label swallows its hint, whose
    // "username/password" would substring-match "Name" (and "Username").
    return this.root.getByRole('textbox', { name: 'Name', exact: true });
  }

  get urlField(): Locator {
    // Anchored: the URL field's label swallows its warning/error hint, while
    // Host alias's hint mentions "URL" mid-sentence.
    return this.root.getByRole('textbox', { name: /^URL\b/ });
  }

  get hostAliasField(): Locator {
    return this.root.getByLabel(/^Host alias/);
  }

  get save(): Locator {
    return this.root.getByRole('button', { name: 'Save' });
  }

  get cancel(): Locator {
    return this.root.getByRole('button', { name: 'Cancel' });
  }

  get urlErrorHint(): Locator {
    return this.root.locator('.hint.danger-text');
  }

  get insecureWarning(): Locator {
    return this.root.locator('.hint.warn-text');
  }

  get setupHints(): Locator {
    return this.root.locator('.setup-hints');
  }

  get backendSelect(): Locator {
    return this.root.getByLabel('Backend');
  }

  get backendHint(): Locator {
    // Scoped to the Backend field: the Authentication select has a hint too.
    return this.root.locator('label.field', { hasText: 'Backend' }).locator('.hint');
  }

  get authSelect(): Locator {
    return this.root.getByLabel('Authentication');
  }

  get authHint(): Locator {
    return this.root.locator('label.field', { hasText: 'Authentication' }).locator('.hint');
  }

  get usernameField(): Locator {
    // By role, anchored: the Backend select's label swallows its hint, whose
    // "username/password" would substring-match "Username".
    return this.root.getByRole('textbox', { name: /^Username/ });
  }

  get passwordField(): Locator {
    // Exact: the remember-checkbox label and the Backend hint say "password" too.
    return this.root.getByLabel('Password', { exact: true });
  }

  get rememberPasswordCheckbox(): Locator {
    return this.root.getByRole('checkbox', { name: /Remember the password/ });
  }

  get keyField(): Locator {
    // Exact: the Authentication select's label says "key" in its option and hint.
    return this.root.getByLabel('Key', { exact: true });
  }

  get rememberKeyCheckbox(): Locator {
    return this.root.getByRole('checkbox', { name: /Remember the key/ });
  }

  /** The eye button of the password or key field: "Show password", "Hide key", … */
  get revealButton(): Locator {
    return this.root.getByRole('button', { name: /^(Show|Hide) (password|key)$/ });
  }

  /** The "open the server's page" link (wss:// URLs, ticket backend). */
  get trustLink(): Locator {
    return this.root.getByRole('link', { name: /Open the server's page/ });
  }

  get tokenUrlField(): Locator {
    return this.root.getByLabel('Token URL');
  }

  get tokenUrlErrorHint(): Locator {
    return this.root.locator('label.field', { hasText: 'Token URL' }).locator('.hint.danger-text');
  }

  get tokenHeadersField(): Locator {
    return this.root.getByLabel('Request headers');
  }

  get tokenHeadersErrorHint(): Locator {
    return this.root
      .locator('label.field', { hasText: 'Request headers' })
      .locator('.hint.danger-text');
  }

  /** The collapsed Advanced section: the ticket exchange's names, and the token endpoint's paths. */
  get advanced(): Locator {
    return this.root.locator('details.advanced');
  }

  /** Open the Advanced section; its fields are hidden until it is. */
  async openAdvanced(): Promise<void> {
    const open = await this.advanced.evaluate((el) => (el as HTMLDetailsElement).open);
    if (!open) await this.advanced.locator('summary').click();
  }

  // The labels swallow their hints, and the Authentication hints say "ticket
  // endpoint": anchored, so only the field's own label matches.
  get ticketEndpointField(): Locator {
    return this.root.getByLabel(/^Ticket endpoint/);
  }

  get ticketJsonPathField(): Locator {
    return this.root.getByLabel(/^Ticket JSON path/);
  }

  get subprotocolField(): Locator {
    return this.root.getByLabel(/^Subprotocol prefix/);
  }

  get tokenPathField(): Locator {
    return this.root.getByLabel('Token JSON path');
  }

  get lifetimePathField(): Locator {
    return this.root.getByLabel('Lifetime JSON path');
  }

  get fallbackMinutesField(): Locator {
    return this.root.getByLabel('Fallback lifetime (minutes)');
  }

  async fill(name: string, url: string): Promise<void> {
    await this.nameField.fill(name);
    await this.urlField.fill(url);
  }
}

export class ConnectionCard {
  constructor(
    readonly page: Page,
    readonly name: string,
  ) {}

  get root(): Locator {
    return this.page.locator('div.conn-card').filter({ hasText: this.name }).first();
  }

  get testButton(): Locator {
    return this.root.getByRole('button', { name: 'Test', exact: true });
  }

  get editButton(): Locator {
    return this.root.getByRole('button', { name: 'Edit' });
  }

  get menuButton(): Locator {
    return this.root.getByRole('button', { name: 'More' });
  }

  get statusBadge(): Locator {
    return this.root.locator('.badge.muted').first();
  }

  get testingRow(): Locator {
    return this.root.locator('.test-pending').filter({ hasText: 'Testing' });
  }

  get matrixError(): Locator {
    return this.root.locator('.test-error');
  }

  matrixRow(label: string): Locator {
    return this.root.getByRole('row').filter({ hasText: label });
  }

  get summary(): Locator {
    return this.root.locator('.summary');
  }

  /** The labelled authentication-methods block at the bottom of a Test result. */
  get authMethods(): Locator {
    return this.root.locator('.auth-methods');
  }

  get protocolBadge(): Locator {
    return this.root.locator('.badge.ok').filter({ hasText: /protocol v\d/ });
  }
}

export class ConnectionsPage {
  readonly dialog: ConnectionDialog;

  constructor(readonly page: Page) {
    this.dialog = new ConnectionDialog(page);
  }

  get heading(): Locator {
    return this.page.getByRole('heading', { name: 'Connections' });
  }

  get addButton(): Locator {
    return this.page.getByRole('button', { name: 'Add connection' });
  }

  get emptyState(): Locator {
    return this.page.getByRole('heading', { name: 'No agents yet' });
  }

  card(name: string): ConnectionCard {
    return new ConnectionCard(this.page, name);
  }
}
