import type { Locator, Page } from '@playwright/test';

/** The new-session dialog: choose a directory and create a session there. */
export class AddProjectDialog {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.getByRole('dialog', { name: /^New session on / });
  }

  get pathField(): Locator {
    return this.root.getByRole('textbox', { name: "Working directory on the agent's host" });
  }

  get directorySuggestions(): Locator {
    return this.root.getByRole('group', { name: 'Known directories:' }).getByRole('button');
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
