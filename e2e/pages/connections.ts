import type { Locator, Page } from '@playwright/test';

/** The connections manager: the connection dialog and the per-connection cards with their Test matrix. */

export class ConnectionDialog {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.getByRole('dialog', { name: 'Connection' });
  }

  get nameField(): Locator {
    return this.root.getByLabel('Name');
  }

  get urlField(): Locator {
    return this.root.getByLabel('URL');
  }

  get enabledCheckbox(): Locator {
    return this.root.getByRole('checkbox', { name: 'Enabled' });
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
