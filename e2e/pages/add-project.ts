import type { Locator, Page } from '@playwright/test';

/** The add-project dialog: a path field and the Create session action that opens a session there. */
export class AddProjectDialog {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.getByRole('dialog', { name: 'Add project' });
  }

  get pathField(): Locator {
    return this.root.getByLabel(/Absolute path/);
  }

  get create(): Locator {
    return this.root.getByRole('button', { name: 'Create session' });
  }

  get cancel(): Locator {
    return this.root.getByRole('button', { name: 'Cancel' });
  }

  get error(): Locator {
    return this.root.locator('.danger-text');
  }

  get creating(): Locator {
    return this.root.locator('.spinner');
  }

  async fill(path: string): Promise<void> {
    await this.pathField.fill(path);
  }
}
