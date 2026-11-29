import type { Locator, Page } from '@playwright/test';

/**
 * Menus render in a CDK overlay outside the component that opened them, so
 * they are found from the page root. Assumes at most one menu is open.
 */
export function menu(page: Page): {
  item(name: string): Locator;
  panel(): Locator;
} {
  return {
    item(name: string): Locator {
      return page.getByRole('menuitem', { name });
    },
    panel(): Locator {
      return page.getByRole('menu');
    },
  };
}
