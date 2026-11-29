import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { ConnectionService } from '../../core/state/connection.service';
import { normalizeCwd } from '../../core/state/project-index';
import { Icon } from '../../ui/icon';

/** What the connection status banner shows, and which action it offers. */
interface Banner {
  /** A spinner when null. */
  icon: string | null;
  text: string;
  action?: 'enable' | 'connect' | 'reconnect' | 'connections';
  error?: boolean;
}

/** Serves `/c/:connectionId` (connection mode) and `/c/:connectionId/d/:cwd` (project mode). */
@Component({
  selector: 'app-browse-page',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (runtime(); as rt) {
      <div class="browse">
        <header class="head">
          <div class="crumbs ellipsis grow">
            @if (cwd(); as path) {
              <a class="crumb" [routerLink]="['/c', rt.id]">{{ rt.config.name }}</a>
              <span class="crumb-sep">›</span>
              <span class="crumb title ellipsis">{{ folderOf(path) }}</span>
            } @else {
              <span class="crumb title">{{ rt.config.name }}</span>
            }
          </div>
        </header>
        @if (banner(); as b) {
          <div class="banner" [class.error]="b.error" role="status">
            @if (b.icon; as icon) {
              <app-icon [name]="icon" [size]="13" />
            } @else {
              <span class="spinner" aria-hidden="true"></span>
            }
            <span class="ellipsis grow">{{ b.text }}</span>
            @switch (b.action) {
              @case ('enable') {
                <button type="button" class="btn small" (click)="rt.setEnabled(true)">
                  Enable
                </button>
              }
              @case ('connect') {
                <button type="button" class="btn small" (click)="rt.reconnect()">Connect</button>
              }
              @case ('reconnect') {
                <button type="button" class="btn small" (click)="rt.reconnect()">Reconnect</button>
              }
              @case ('connections') {
                <a class="btn small" routerLink="/connections">Open</a>
              }
            }
          </div>
        }
        <div class="body">
          <div class="pane">
            @if (cwd(); as path) {
              <h2 class="kind">Project</h2>
              <span class="meta mono ellipsis" [title]="path">{{ path }}</span>
              @if (project()) {
                <p class="muted">
                  Choose a session from the list on the left, or start a new one with the + beside
                  the project.
                </p>
              } @else {
                <p class="muted">
                  The agent lists no sessions for this path yet. Starting one is the only way in.
                </p>
                <a class="btn primary" [routerLink]="['/c', rt.id, 'd', path, 'new']">
                  <app-icon name="plus" [size]="13" /> New session
                </a>
              }
            } @else {
              <h2 class="kind">Connection</h2>
              @if (agentLabel()) {
                <span class="meta ellipsis">{{ agentLabel() }}</span>
              }
              <span class="meta mono ellipsis">{{ rt.config.url }}</span>
              <p class="muted">Choose a session from the list on the left, or add a project.</p>
            }
          </div>
        </div>
      </div>
    } @else {
      <div class="pane-error">
        <app-icon name="error" [size]="20" />
        <h2>Connection not found</h2>
        <p class="muted">The connection may have been removed.</p>
        <a class="btn" routerLink="/connections">Connections</a>
      </div>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
    }
    .browse {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
    }
    .head {
      display: flex;
      align-items: center;
      gap: var(--pad-md);
      padding: 6px var(--pad-lg) 6px var(--head-inset, var(--pad-xl));
      min-height: 48px;
      border-bottom: 1px solid var(--border);
      background: var(--bg);
      flex: none;
    }
    .crumbs {
      color: var(--text-faint);
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      font-size: 13px;
    }
    .crumb {
      color: inherit;
      text-decoration: none;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    a.crumb:hover {
      color: var(--text);
    }
    .crumb.title {
      color: var(--text);
    }
    .crumb-sep {
      flex: none;
    }
    .banner {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px var(--pad-lg);
      background: var(--bg-inset);
      color: var(--text-muted);
      font-size: 12.5px;
      flex: none;
    }
    .banner.error {
      background: var(--danger-soft);
      color: var(--danger);
    }
    .body {
      flex: 1 1 auto;
      overflow-y: auto;
      padding: var(--pad-lg) var(--pad-xl);
    }
    .pane {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: var(--pad-md);
      max-width: 760px;
      margin: 0 auto;
      padding-top: var(--pad-xl);
      text-align: center;
    }
    .pane p {
      margin: 0;
    }
    .kind {
      margin: 0;
      font-size: 16px;
      font-weight: 500;
    }
    .meta {
      color: var(--text-faint);
      font-size: 12px;
      max-width: 100%;
    }
    .pane-error {
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: var(--pad-md);
      color: var(--text-muted);
      padding: var(--pad-lg);
    }
    .pane-error h2 {
      margin: 0;
      color: var(--text);
    }
    .pane-error p {
      margin: 0;
    }
  `,
})
export class BrowsePage {
  private readonly route = inject(ActivatedRoute);
  private readonly connections = inject(ConnectionService);

  private readonly params = toSignal(this.route.paramMap, {
    initialValue: this.route.snapshot.paramMap,
  });

  /** The connection being browsed; null when its config no longer exists. */
  protected readonly runtime = computed(() => {
    const id = this.params().get('connectionId');
    return (id && this.connections.get(id)) || null;
  });

  /** The `d/:cwd` segment — present in project mode, absent in connection mode. */
  protected readonly cwd = computed(() => this.params().get('cwd') || null);

  /** The rail's project for `cwd`, when the agent lists sessions for it. */
  protected readonly project = computed(() => {
    const runtime = this.runtime();
    const path = this.cwd();
    if (!runtime || !path) return null;
    const normalized = normalizeCwd(path);
    return runtime.projects().find((p) => p.cwd === normalized) ?? null;
  });

  protected readonly banner = computed<Banner | null>(() => {
    const runtime = this.runtime();
    if (!runtime) return null;
    switch (runtime.status()) {
      case 'disabled':
        return { icon: 'zap', text: 'Connection disabled', action: 'enable' };
      case 'auth-required':
        return {
          icon: 'key',
          text: 'Authentication required — see Connections',
          action: 'connections',
        };
      case 'error':
        return {
          icon: 'error',
          text: runtime.errorText() ?? 'Connection failed',
          action: 'reconnect',
          error: true,
        };
      case 'connecting':
      case 'initializing':
        return { icon: null, text: 'Connecting…' };
      case 'reconnecting':
        return {
          icon: null,
          text: `${runtime.errorText() ?? 'Connection lost'} — reconnecting…`,
        };
      case 'idle':
        return { icon: 'plugOff', text: 'Not connected', action: 'connect' };
      default:
        return null; // ready: no banner
    }
  });

  protected readonly agentLabel = computed(() => {
    const info = this.runtime()?.agentInfo();
    if (!info) return '';
    const name = info.title ?? info.name;
    return info.version ? `${name} ${info.version}` : name;
  });

  constructor() {
    effect(() => {
      const runtime = this.runtime();
      const path = this.cwd();
      if (!runtime) return;
      // `untracked`: once per route, as in the rail's reveal effect; tracked,
      // every collapse would instantly re-expand the rows.
      untracked(() => {
        if (!runtime.expanded()) runtime.setExpanded(true);
        if (path) {
          if (!runtime.isProjectExpanded(path)) runtime.setProjectExpanded(path, true);
          // The project's own first page may not be loaded yet.
          void runtime.loadProjectSessions(path);
        }
      });
    });
  }

  protected folderOf(cwd: string): string {
    const parts = cwd.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? cwd;
  }
}
