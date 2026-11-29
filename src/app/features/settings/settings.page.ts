import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { PersistenceStore, type DisplayPreferences } from '../../core/persistence/local-storage';
import { HighlightService } from '../../ui/highlight';

/** Routed at `/settings`. Each control writes one `DisplayPreferences` field. */
@Component({
  selector: 'app-settings-page',
  imports: [],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <header class="page-head"><h1>Settings</h1></header>

      <section class="card">
        <h2>Appearance</h2>
        <div class="row">
          <label class="field grow">
            <span class="label-text">Theme</span>
            <select
              class="input"
              [value]="prefs().theme"
              (change)="set('theme', $any($event.target).value)"
            >
              <option value="system">Follow the OS</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label class="field grow">
            <span class="label-text">Density</span>
            <select
              class="input"
              [value]="prefs().density"
              (change)="set('density', $any($event.target).value)"
            >
              <option value="comfortable">Comfortable</option>
              <option value="compact">Compact</option>
            </select>
          </label>
          <label class="field grow">
            <span class="label-text">Diff view</span>
            <select
              class="input"
              [value]="prefs().diffView"
              (change)="set('diffView', $any($event.target).value)"
            >
              <option value="unified">Unified</option>
              <option value="split">Split</option>
            </select>
          </label>
        </div>
      </section>

      <section class="card">
        <h2>Conversation</h2>
        <label class="check">
          <input
            type="checkbox"
            [checked]="prefs().collapseThinking"
            (change)="set('collapseThinking', $any($event.target).checked)"
          />
          <span>Collapse thinking blocks by default</span>
        </label>
        <label class="check">
          <input
            type="checkbox"
            [checked]="prefs().collapseToolCalls"
            (change)="set('collapseToolCalls', $any($event.target).checked)"
          />
          <span>Collapse tool calls by default</span>
        </label>
        <label class="check">
          <input
            type="checkbox"
            [checked]="prefs().enterToSend"
            (change)="set('enterToSend', $any($event.target).checked)"
          />
          <span>Enter sends the message (Shift+Enter for a newline)</span>
        </label>
        <label class="field">
          <span class="label-text">Empty sessions left behind</span>
          <select
            class="input"
            [value]="prefs().deleteEmptySessions"
            (change)="set('deleteEmptySessions', $any($event.target).value)"
          >
            <option value="always">
              Delete on leave (recommended, where the agent supports it)
            </option>
            <option value="ask">Ask before deleting</option>
            <option value="never">Never delete</option>
          </select>
        </label>
      </section>

      <section class="card">
        <h2>Connections</h2>
        <label class="check">
          <input
            type="checkbox"
            [checked]="prefs().autoConnect"
            (change)="set('autoConnect', $any($event.target).checked)"
          />
          <span>Connect to all agents when the page loads</span>
        </label>
      </section>

      <section class="card">
        <h2>Attention</h2>
        <label class="check">
          <input
            type="checkbox"
            [checked]="prefs().notifications"
            (change)="toggleNotifications($any($event.target).checked)"
          />
          <span>Browser notifications when a hidden tab needs input or a turn finishes</span>
        </label>
      </section>

      <section class="card">
        <h2>About</h2>
        <p class="muted">
          agent-mission-control — a browser UI for talking to coding agents over the
          <a href="https://agentclientprotocol.com" target="_blank" rel="noopener noreferrer"
            >Agent Client Protocol</a
          >. The browser persists only how to reach your agents (plus display preferences); sessions
          and history are always re-derived from the agent.
        </p>
      </section>
    </div>
  `,
  styles: `
    :host {
      display: block;
      height: 100%;
      overflow-y: auto;
    }
    .page {
      max-width: 720px;
      margin: 0 auto;
      padding: var(--pad-lg);
      display: flex;
      flex-direction: column;
      gap: var(--pad-lg);
    }
    .page-head h1 {
      margin: 0;
      font-size: 18px;
    }
    .card {
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      background: var(--bg-raised);
      padding: var(--pad-lg);
      display: flex;
      flex-direction: column;
      gap: var(--pad-md);
    }
    .card h2 {
      margin: 0 0 4px;
      font-size: 14px;
    }
    .row {
      display: flex;
      gap: var(--pad-lg);
    }
    .check {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .check input {
      width: auto;
    }
  `,
})
export class SettingsPage {
  private readonly persistence = inject(PersistenceStore);
  private readonly highlight = inject(HighlightService);

  readonly prefs = this.persistence.prefs;

  constructor() {
    this.applyTheme(this.prefs().theme);
  }

  set<K extends keyof DisplayPreferences>(key: K, value: DisplayPreferences[K]): void {
    this.persistence.updatePrefs({ [key]: value } as Partial<DisplayPreferences>);
    if (key === 'theme') this.applyTheme(value as DisplayPreferences['theme']);
    if (key === 'density') this.applyDensity(value as DisplayPreferences['density']);
  }

  /** `system` removes the override so the stylesheet's `prefers-color-scheme` rules apply. */
  private applyTheme(theme: 'system' | 'light' | 'dark'): void {
    if (typeof document === 'undefined') return;
    if (theme === 'system') {
      document.documentElement.removeAttribute('data-theme');
      this.highlight.setTheme(window.matchMedia('(prefers-color-scheme: dark)').matches);
    } else {
      document.documentElement.setAttribute('data-theme', theme);
      this.highlight.setTheme(theme === 'dark');
    }
  }

  private applyDensity(density: 'comfortable' | 'compact'): void {
    if (typeof document === 'undefined') return;
    if (density === 'compact') document.documentElement.setAttribute('data-density', 'compact');
    else document.documentElement.removeAttribute('data-density');
  }

  toggleNotifications(enabled: boolean): void {
    this.set('notifications', enabled);
    if (enabled && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
  }
}
