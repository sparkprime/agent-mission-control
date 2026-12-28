import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { ConnectionService } from '../../core/state/connection.service';
import { normalizeCwd } from '../../core/state/project-index';
import { childDirectories } from '../../core/state/project-folders';
import { SessionStore } from '../../core/state/session.store';
import { Icon } from '../../ui/icon';
import { relativeTime } from '../../ui/format';

/** What the connection status banner shows, and which action it offers. */
interface Banner {
  /** A spinner when null. */
  icon: string | null;
  text: string;
  action?: 'enable' | 'connect' | 'reconnect' | 'connections';
  error?: boolean;
}

/** What every session listing on a page needs of a summary. */
interface SessionRow {
  sessionId: string;
  cwd: string;
  title: string | null;
  updatedAt: string | null;
}

/**
 * Serves `/c/:connectionId` (connection mode) and `/c/:connectionId/d/:cwd`
 * (project mode): the page for a rail click that names no session. Such a
 * click never creates one; the page is the node's own view — a directory
 * shows its sessions and the directories nested under it, a connection
 * shows its directories and its recent sessions — so arriving somewhere
 * always shows what is there (`docs/decisions/browse-lists-children.md`).
 * The rail remains the map of everything; this is the local view of one
 * node, which is what a phone can show with the rail hidden.
 */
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
                <a class="btn small" routerLink="/settings">Open</a>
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
                <a class="btn primary" [routerLink]="['/c', rt.id, 'd', path, 'new']">
                  <app-icon name="plus" [size]="13" /> New session
                </a>
              } @else {
                <p class="muted">
                  The agent lists no sessions for this path yet. Starting one is the only way in.
                </p>
                <a class="btn primary" [routerLink]="['/c', rt.id, 'd', path, 'new']">
                  <app-icon name="plus" [size]="13" /> New session
                </a>
              }
              @if (directories().length > 0) {
                <section class="list directories">
                  <h3>Directories</h3>
                  @for (dir of directories(); track dir.path) {
                    <a class="entry" [routerLink]="['/c', rt.id, 'd', dir.path]" [title]="dir.path">
                      <app-icon name="folder" [size]="13" />
                      <span class="ellipsis grow">{{ dir.label }}</span>
                    </a>
                  }
                </section>
              }
              @if (sessions().length > 0) {
                <section class="list sessions">
                  <h3>Sessions</h3>
                  @for (row of sessions(); track row.sessionId) {
                    <a
                      class="entry"
                      [routerLink]="['/c', rt.id, 'd', row.cwd || path, 's', row.sessionId]"
                    >
                      @if (running(row.sessionId)) {
                        <span class="spinner" aria-label="Running"></span>
                      }
                      @if (needsInput(row.sessionId)) {
                        <span class="dot warn attention" aria-label="Needs input"></span>
                      }
                      <span class="ellipsis grow">{{ row.title || 'Untitled' }}</span>
                      <span class="faint">{{
                        row.updatedAt ? relativeTime(row.updatedAt, now()) : ''
                      }}</span>
                    </a>
                  }
                  @if (rt.hasMoreForProject(normalizeCwd(path))) {
                    <button
                      type="button"
                      class="btn small more"
                      [disabled]="rt.listing()"
                      (click)="rt.loadMoreForProject(normalizeCwd(path))"
                    >
                      @if (rt.listing()) {
                        <span class="spinner"></span>
                      }
                      More
                    </button>
                  }
                </section>
              }
            } @else {
              <h2 class="kind">Connection</h2>
              @if (agentLabel()) {
                <span class="meta ellipsis">{{ agentLabel() }}</span>
              }
              <span class="meta mono ellipsis">{{ rt.config.url }}</span>
              <a class="btn primary" [routerLink]="['/settings', 'add-project', rt.id]">
                <app-icon name="plus" [size]="13" /> New session in…
              </a>
              @if (rt.status() === 'ready' && projects().length === 0) {
                <p class="muted">No sessions yet.</p>
              } @else {
                @if (projects().length > 0) {
                  <section class="list directories">
                    <h3>Directories</h3>
                    @for (project of projects(); track project.cwd) {
                      <a class="entry" [routerLink]="['/c', rt.id, 'd', project.cwd]">
                        <app-icon name="folder" [size]="13" />
                        <span class="ellipsis grow" [title]="project.cwd">{{ project.label }}</span>
                        @if (project.lastActivity) {
                          <span class="faint">{{ relativeTime(project.lastActivity, now()) }}</span>
                        }
                      </a>
                    }
                  </section>
                }
                @if (recentSessions().length > 0) {
                  <section class="list sessions">
                    <h3>Recent sessions</h3>
                    @for (row of recentSessions(); track row.sessionId) {
                      <a
                        class="entry"
                        [routerLink]="['/c', rt.id, 'd', row.cwd, 's', row.sessionId]"
                      >
                        @if (running(row.sessionId)) {
                          <span class="spinner" aria-label="Running"></span>
                        }
                        @if (needsInput(row.sessionId)) {
                          <span class="dot warn attention" aria-label="Needs input"></span>
                        }
                        <span class="ellipsis grow">{{ row.title || 'Untitled' }}</span>
                        <span class="faint">{{
                          row.updatedAt ? relativeTime(row.updatedAt, now()) : ''
                        }}</span>
                      </a>
                    }
                  </section>
                }
              }
            }
          </div>
        </div>
      </div>
    } @else {
      <div class="pane-error">
        <app-icon name="error" [size]="20" />
        <h2>Connection not found</h2>
        <p class="muted">The connection may have been removed.</p>
        <a class="btn" routerLink="/settings">Connections</a>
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
    .list {
      display: flex;
      flex-direction: column;
      gap: 2px;
      width: 100%;
      max-width: 520px;
      text-align: start;
    }
    .list h3 {
      margin: 8px 0 2px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--text-faint);
    }
    .entry {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      border-radius: var(--radius-sm);
      text-decoration: none;
      color: var(--text);
    }
    .entry:hover {
      background: var(--bg-hover);
    }
    .entry app-icon {
      flex: none;
      color: var(--text-muted);
    }
    .entry .faint {
      flex: none;
      color: var(--text-faint);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
    }
    .more {
      align-self: flex-start;
      margin-top: 4px;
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
  private readonly sessionStore = inject(SessionStore);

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
          text: 'Authentication required — see Settings',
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
          text: runtime.errorText()
            ? runtime.errorText() + ' — reconnecting…'
            : 'Connection lost — reconnecting…',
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
    return info.version ? name + ' ' + info.version : name;
  });

  /** The connection's projects, newest first. */
  protected readonly projects = computed(() => this.runtime()?.projects() ?? []);

  /** The directories nested under this one, group-only chains compacted. */
  protected readonly directories = computed(() => {
    const runtime = this.runtime();
    const path = this.cwd();
    return runtime && path ? childDirectories(runtime.projects(), path) : [];
  });

  /** The project's sessions, newest first. */
  protected readonly sessions = computed<SessionRow[]>(() =>
    (this.project()?.sessions ?? []).map((session) => ({
      sessionId: session.sessionId,
      cwd: session.cwd,
      title: session.title ?? null,
      updatedAt: session.updatedAt ?? null,
    })),
  );

  /** The connection's newest sessions across every project. */
  protected readonly recentSessions = computed<SessionRow[]>(() => {
    const rows = this.projects().flatMap((project) =>
      project.sessions.map((session) => ({
        sessionId: session.sessionId,
        cwd: session.cwd,
        title: session.title ?? null,
        updatedAt: session.updatedAt ?? null,
      })),
    );
    rows.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    return rows.slice(0, 10);
  });

  /** Ticks once a minute so the relative times stay current. */
  protected readonly now = signal(Date.now());

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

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

  /**
   * A session's known activity: the open session's own model is the truth
   * for it; every other session reads what its connection last heard, the
   * same source the rail's rows read.
   */
  protected running(sessionId: string): boolean {
    const open = this.sessionStore.current();
    if (open && open.connection.id === this.runtime()?.id && open.sessionId === sessionId) {
      return open.model.state().activity === 'running';
    }
    return this.runtime()?.activityOf(sessionId)?.state === 'running';
  }

  protected needsInput(sessionId: string): boolean {
    const open = this.sessionStore.current();
    if (open && open.connection.id === this.runtime()?.id && open.sessionId === sessionId) {
      return open.model.pending().length > 0;
    }
    const runtime = this.runtime();
    return (
      !!runtime &&
      (runtime.hasHeldRequests(sessionId) ||
        runtime.activityOf(sessionId)?.state === 'requires_action')
    );
  }

  protected readonly normalizeCwd = normalizeCwd;
  protected readonly relativeTime = relativeTime;

  protected folderOf(cwd: string): string {
    const parts = cwd.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? cwd;
  }
}
