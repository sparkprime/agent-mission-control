import type { Locator, Page } from '@playwright/test';

/**
 * The home page: the queue a return visit reads — sessions that need input,
 * sessions that run, recent sessions, one-click starts in the most recently
 * used directories, and a link to every connection's directories.
 */
export class LandingPage {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.locator('app-landing-page');
  }

  /** The rows of the Needs input section. */
  get needsInput(): Locator {
    return this.root.locator('.list.needs .entry');
  }

  /** The rows of the Running section. */
  get running(): Locator {
    return this.root.locator('.list.running .entry');
  }

  /** The rows of the Recent section. */
  get recent(): Locator {
    return this.root.locator('.list.recent .entry');
  }

  /** The rows of the Start in… section: one-click starts in recent directories. */
  get startIn(): Locator {
    return this.root.locator('.list.start .entry');
  }

  /** The rows of the All directories section: one per connection. */
  get connections(): Locator {
    return this.root.locator('.list.connections .entry');
  }
}
