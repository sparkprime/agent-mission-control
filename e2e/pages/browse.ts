import type { Locator, Page } from '@playwright/test';

/**
 * The browse pane: the picker shown in the main area when a rail click names
 * no session (a connection name or a project label), as a connection's
 * project list or one project's sessions.
 */
export class BrowsePage {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.locator('app-browse-page');
  }

  /** The status banner: connection disabled, not connected, failed, … */
  get banner(): Locator {
    return this.root.locator('.banner');
  }

  get enableButton(): Locator {
    return this.banner.getByRole('button', { name: 'Enable' });
  }

  get connectButton(): Locator {
    return this.banner.getByRole('button', { name: 'Connect', exact: true });
  }

  get reconnectButton(): Locator {
    return this.banner.getByRole('button', { name: 'Reconnect' });
  }

  /** The breadcrumb trail in the header. */
  get crumbs(): Locator {
    return this.root.locator('.crumbs');
  }

  /** The pane's heading: which kind of node this is. */
  get heading(): Locator {
    return this.root.locator('.pane .kind');
  }

  /** The pane's metadata lines: agent and address, or a project's path. */
  get meta(): Locator {
    return this.root.locator('.pane .meta');
  }

  /** Project mode: the full path. */
  get projectPath(): Locator {
    return this.meta;
  }

  /** The New session link, offered only where the rail has no project to offer it. */
  get newSessionButton(): Locator {
    return this.root.getByRole('link', { name: 'New session' });
  }
}
