import type { Locator, Page } from '@playwright/test';

/**
 * The browse pane: the page for a rail click that names no session — a
 * connection page (directories and recent sessions) or a directory page (its
 * sessions and the directories nested under it).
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

  /** The New session link, on every directory page. */
  get newSessionButton(): Locator {
    return this.root.getByRole('link', { name: 'New session' });
  }

  /** The connection page's New session in… link, which opens the directory picker. */
  get newSessionInButton(): Locator {
    return this.root.getByRole('link', { name: 'New session in…' });
  }

  /** The directory rows of the page's Directories list. */
  get directoryRows(): Locator {
    return this.root.locator('.list.directories .entry');
  }

  /** The session rows of the page's Sessions or Recent sessions list. */
  get sessionRows(): Locator {
    return this.root.locator('.list.sessions .entry');
  }
}
