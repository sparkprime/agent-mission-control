import type { Locator, Page } from '@playwright/test';

/**
 * Page objects for the session screen: header, transcript, composer, the
 * inline permission card and elicitation form. Also `SettingsPage`.
 */

export class Composer {
  constructor(readonly page: Page) {}

  get textarea(): Locator {
    return this.page.getByLabel('Message');
  }

  get send(): Locator {
    return this.page.getByRole('button', { name: 'Send', exact: true });
  }

  get stop(): Locator {
    return this.page.getByRole('button', { name: /^Stop/ });
  }

  get attachButton(): Locator {
    return this.page.getByRole('button', { name: 'Attach image' });
  }

  get fileInput(): Locator {
    return this.page.locator('input[type="file"]');
  }

  get slashPopover(): Locator {
    return this.page.getByRole('listbox');
  }

  slashOption(name: string): Locator {
    return this.slashPopover.getByRole('option', { name: new RegExp(`/${name}`) });
  }

  get disabledNote(): Locator {
    return this.page.locator('.disabled-note');
  }

  get noImagesHint(): Locator {
    return this.page.locator('.hint-line').filter({ hasText: 'does not accept image attachments' });
  }

  get sendErrorBadge(): Locator {
    return this.page.getByRole('alert').filter({ hasText: /.+/ });
  }

  get thumbs(): Locator {
    return this.page.locator('.thumb');
  }

  async type(text: string): Promise<void> {
    await this.textarea.fill(text);
  }

  /** The input's rendered height in px: the box sizes to its content. */
  async height(): Promise<number> {
    return this.textarea.evaluate((el) => el.getBoundingClientRect().height);
  }

  async send_(text: string): Promise<void> {
    await this.type(text);
    await this.send.click();
  }
}

export class PermissionCard {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.getByRole('alertdialog', { name: 'Permission request' });
  }

  get all(): Locator {
    return this.page.locator('app-permission-card');
  }

  option(name: string): Locator {
    // The option buttons carry a numeric key hint in their accessible name
    // ("Allow once 1"), so match on visible text.
    return this.all.locator('button', { hasText: name }).first();
  }

  get dismiss(): Locator {
    return this.all.getByRole('button', { name: 'Dismiss request' });
  }
}

export class ElicitationForm {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.getByRole('dialog', { name: 'Agent question' });
  }

  get all(): Locator {
    return this.page.locator('app-elicitation-form');
  }

  field(name: string): Locator {
    return this.all.locator(`[name="${name}"]`);
  }

  /** One answer row (label plus description), by its visible text. */
  choice(text: string | RegExp): Locator {
    return this.all.locator('label.choice', { hasText: text });
  }

  /** The free-text box that appears once "Type your own answer" is chosen. */
  get ownAnswer(): Locator {
    return this.all.getByRole('textbox', { name: 'Your own answer' });
  }

  /** The question text of each field, in page order. */
  get questions(): Locator {
    return this.all.locator('.field-desc');
  }

  get accept(): Locator {
    return this.all.getByRole('button', { name: 'Accept' });
  }

  get decline(): Locator {
    return this.all.getByRole('button', { name: 'Decline' });
  }
}

export class SessionPage {
  readonly composer: Composer;
  readonly permission: PermissionCard;
  readonly elicitation: ElicitationForm;

  constructor(readonly page: Page) {
    this.composer = new Composer(page);
    this.permission = new PermissionCard(page);
    this.elicitation = new ElicitationForm(page);
  }

  get crumbs(): Locator {
    return this.page.locator('.crumbs');
  }

  crumb(text: string | RegExp): Locator {
    return this.crumbs.locator('.crumb').filter({ hasText: text });
  }

  /**
   * The title crumb itself, which opens the rename editor — present only
   * while the agent supports renaming. Located by class, not role and name:
   * the button's accessible name is the session title, which can equal
   * another control's label.
   */
  get renameButton(): Locator {
    return this.page.locator('app-session-header .title-btn');
  }

  /** The inline rename input. */
  get titleInput(): Locator {
    return this.page.getByLabel('Session title');
  }

  get actionsButton(): Locator {
    return this.page.getByRole('button', { name: 'Session actions' });
  }

  /**
   * The header's New session link, which starts the next session in the
   * open session's project. Scoped to the header because the rail's project
   * rows carry a link of the same name.
   */
  get newSessionLink(): Locator {
    return this.page
      .locator('app-session-header')
      .getByRole('link', { name: 'New session in this project' });
  }

  /** A rename failure surfaced next to the crumbs. */
  get renameError(): Locator {
    return this.page.locator('app-session-header').getByRole('alert');
  }

  get activityPill(): Locator {
    return this.page.locator('.pill');
  }

  /** The header context meter, present once the agent reports a size. */
  get usageMeter(): Locator {
    return this.page.locator('app-session-header .usage');
  }

  /** The session cost, present once the agent reports one. */
  get costLabel(): Locator {
    return this.page.locator('app-session-header .cost-label');
  }

  /** The running-work strip under the transcript; empty when nothing runs. */
  get workStrip(): Locator {
    return this.page.locator('app-work-strip .work-strip');
  }

  /** One strip chip, by the label it shows. */
  workStripItem(label: string | RegExp): Locator {
    return this.page.locator('app-work-strip .strip-item').filter({ hasText: label });
  }

  get banner(): Locator {
    return this.page.locator('.banner');
  }

  get errorPane(): Locator {
    return this.page.locator('.pane-error');
  }

  get errorTitle(): Locator {
    return this.errorPane.locator('h2');
  }

  get retryButton(): Locator {
    return this.errorPane.getByRole('button', { name: 'Retry' });
  }

  get openingStatus(): Locator {
    return this.page
      .locator('.pane-status')
      .filter({ hasText: /Opening session|Creating session/ });
  }
}

export class Transcript {
  constructor(readonly page: Page) {}

  get scroll(): Locator {
    return this.page.locator('.transcript-scroll');
  }

  get empty(): Locator {
    return this.page.locator('.empty').filter({ hasText: 'No messages yet' });
  }

  userMessage(text?: string | RegExp): Locator {
    const base = this.page.locator('app-message-entity .msg.user');
    return text === undefined ? base : base.filter({ hasText: text });
  }

  agentMessage(text?: string | RegExp): Locator {
    const base = this.page.locator('app-message-entity .msg.agent');
    return text === undefined ? base : base.filter({ hasText: text });
  }

  /** The green record an answered question leaves, by its visible text. */
  answer(text?: string | RegExp): Locator {
    const base = this.page.locator('app-answer-entity');
    return text === undefined ? base : base.filter({ hasText: text });
  }

  get thoughts(): Locator {
    return this.page.locator('app-thought-entity .thought');
  }

  get thoughtHead(): Locator {
    return this.page.locator('app-thought-entity .thought-head');
  }

  get thoughtBody(): Locator {
    return this.page.locator('app-thought-entity .thought-body');
  }

  /** The spinner in a thought header: present only while that thought streams. */
  get thoughtSpinner(): Locator {
    return this.page.locator('app-thought-entity .thought-head .spinner');
  }

  toolCall(title: string): Locator {
    return this.page.locator('app-tool-call .tool').filter({ hasText: title });
  }

  toolCallRow(title: string): Locator {
    return this.page.locator('app-tool-call .tool-row').filter({ hasText: title });
  }

  /** The elapsed on a call's row: ticks while it runs, frozen once it ends. */
  toolCallTime(title: string): Locator {
    return this.toolCall(title).locator('.tool-time');
  }

  /** The spinner on a call's row: present only while it is confirmed running. */
  toolCallSpinner(title: string): Locator {
    return this.toolCall(title).locator('.spinner');
  }

  /** The "no end reported" marker on a call's row, in place of the spinner. */
  toolCallUnconfirmed(title: string): Locator {
    return this.toolCall(title).locator('.st-unconfirmed');
  }

  /** The same marker on a terminal's card. */
  get terminalUnconfirmed(): Locator {
    return this.page.locator('app-terminal-entity .st-unconfirmed');
  }

  get terminal(): Locator {
    return this.page.locator('app-terminal-entity .term-card');
  }

  get terminalOutput(): Locator {
    return this.page.locator('app-terminal-entity .term-body');
  }

  get notices(): Locator {
    return this.page.locator('app-notice-entity .notice');
  }

  get entities(): Locator {
    return this.page.locator('.transcript-inner > .entity');
  }

  notice(text: string): Locator {
    return this.notices.filter({ hasText: text });
  }

  get jumpToLatest(): Locator {
    return this.page.getByRole('button', { name: 'Jump to latest' });
  }

  /** True when the scroll is at the bottom, within a few pixels. */
  async atBottom(): Promise<boolean> {
    return this.scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 8);
  }

  async scrollTop(): Promise<number> {
    return this.scroll.evaluate((el) => el.scrollTop);
  }

  /**
   * The key (`data-key`) of the first entity visible in the viewport: the
   * scroll anchor the transcript component restores a reading position by,
   * recomputed here for assertions.
   */
  async firstVisibleKey(): Promise<string | null> {
    return this.scroll.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const children = Array.from(el.querySelectorAll<HTMLElement>('[data-key]'));
      for (const child of children) {
        const rect = child.getBoundingClientRect();
        if (rect.bottom > top + 8) return child.getAttribute('data-key');
      }
      return null;
    });
  }

  /**
   * Scroll into the middle of a tall entity — 60px below its top, clear of
   * every entity boundary — and return the resulting scrollTop. The anchor
   * is then that entity with its top 60px above the viewport, so a yank to
   * the anchor's top (− 8px) is a measurable move, not a coincidence.
   */
  async scrollIntoContent(): Promise<number> {
    return this.scroll.evaluate((el) => {
      const elTop = el.getBoundingClientRect().top;
      let offset = 0;
      for (const child of Array.from(el.querySelectorAll<HTMLElement>('[data-key]'))) {
        const rect = child.getBoundingClientRect();
        if (rect.height <= 120) continue;
        offset = rect.top - elTop + el.scrollTop + 60;
        break;
      }
      el.scrollTop = offset > 0 ? offset : Math.floor(el.scrollHeight / 2);
      return el.scrollTop;
    });
  }

  get planPanel(): Locator {
    return this.page.locator('.plan');
  }

  planEntry(content: string): Locator {
    return this.planPanel.locator('.entry').filter({ hasText: content });
  }
}

export class SettingsPage {
  constructor(readonly page: Page) {}

  get heading(): Locator {
    return this.page.getByRole('heading', { name: 'Settings' });
  }

  get themeSelect(): Locator {
    return this.page.getByLabel('Theme');
  }

  get densitySelect(): Locator {
    return this.page.getByLabel('Density');
  }

  get diffViewSelect(): Locator {
    return this.page.getByLabel('Diff view');
  }

  get enterToSendCheckbox(): Locator {
    return this.page
      .locator('label.check')
      .filter({ hasText: 'Enter sends the message' })
      .getByRole('checkbox');
  }

  get autoConnectCheckbox(): Locator {
    return this.page
      .locator('label.check')
      .filter({ hasText: 'Connect to all agents when the page loads' })
      .getByRole('checkbox');
  }

  get notificationsCheckbox(): Locator {
    return this.page
      .locator('label.check')
      .filter({ hasText: 'Browser notifications when a hidden tab' })
      .getByRole('checkbox');
  }
}
