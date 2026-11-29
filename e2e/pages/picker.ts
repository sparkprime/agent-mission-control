import type { Locator, Page } from '@playwright/test';

/**
 * The config bar's value pills open a picker panel in a CDK overlay outside
 * the composer, so it is found from the page root. Assumes at most one is
 * open. The slash popover is a different listbox, never open at the same
 * time.
 */
export function picker(page: Page): {
  pill(optionName: string | RegExp): Locator;
  panel(): Locator;
  option(name: string | RegExp): Locator;
  options(): Locator;
  filter(): Locator;
  heading(text: string | RegExp): Locator;
} {
  const panel = page.locator('.picker-panel');
  return {
    /** A config pill by its accessible name, `Option: value`. */
    pill(optionName: string | RegExp): Locator {
      return page.locator('.config-bar').getByRole('button', { name: optionName });
    },
    panel(): Locator {
      return panel;
    },
    option(name: string | RegExp): Locator {
      return panel.getByRole('option', { name });
    },
    options(): Locator {
      return panel.getByRole('option');
    },
    filter(): Locator {
      return panel.getByRole('textbox');
    },
    heading(text: string | RegExp): Locator {
      return panel.locator('.picker-heading', { hasText: text });
    },
  };
}
