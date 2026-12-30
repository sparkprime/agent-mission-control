import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ConnectionService } from '../../core/state/connection.service';
import type { ConnectionRuntime } from '../../core/state/connection-runtime';
import { enabledHostRuntimes } from '../../core/state/host-groups';
import { SessionStore } from '../../core/state/session.store';
import { relativeTime } from '../../ui/format';
import { Icon } from '../../ui/icon';
import { MenuService } from '../../ui/menu';

/** What a row that opens a session needs of its summary. */
interface HomeSession {
  connId: string;
  connName: string;
  sessionId: string;
  title: string | null;
  cwd: string;
  updatedAt: string | null;
}

/** One host + directory shortcut of the "Start in…" list. */
interface HomeDirectory {
  hostAlias: string;
  cwd: string;
  label: string;
  lastActivity: string | null;
  eligible: ConnectionRuntime[];
}

/**
 * Routed at `/`: the home page. It answers the two questions a return visit
 * asks — what needs me, and where do I pick up — before anything else: the
 * sessions that need input or are running head the page, recent sessions
 * follow, and "Start in…" offers the most recently used host directories as
 * one-click starts (opening a connection chooser when a host has several
 * enabled connections). With no connections yet, it is the onboarding pane
 * instead.
 *
 * The rail answers the same questions as a map; this page answers them as a
 * queue, which is what fits a phone, whose rail sits behind a button. The
 * by-recency ordering the rail's folder tree does not carry lives here
 * (`docs/decisions/one-rail-layout.md` names the trade).
 */
@Component({
  selector: 'app-landing-page',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (runtimes().length === 0) {
      <div class="onboard">
        <div class="logo"><app-icon name="panel" [size]="26" /></div>
        <h1>Mission Control</h1>
        <p class="lede">
          One browser UI for every coding agent that speaks the
          <a href="https://agentclientprotocol.com" target="_blank" rel="noopener noreferrer"
            >Agent Client Protocol</a
          >
          — opencode, Claude Code, Codex, or anything else.
        </p>
        <p class="muted">
          To get started you need an ACP agent reachable over WebSocket (<code>ws://</code> or
          <code>wss://</code>). How that endpoint comes to exist — a relay, a stdio-to-WebSocket
          wrapper, a reverse proxy with auth — is the agent side's business.
        </p>
        <div class="actions">
          <a class="btn primary" routerLink="/settings">Add a connection</a>
        </div>
        <p class="muted small">
          Security note: an ACP server can run commands on its host. Any WebSocket endpoint
          reachable by other web pages without an Origin check or token is a remote-code-execution
          hole — prefer localhost or authenticated <code>wss://</code> endpoints.
        </p>
      </div>
    } @else {
      <div class="home">
        @for (section of sessionLists(); track section.kind) {
          @if (section.rows.length > 0) {
            <section class="list" [class]="section.kind">
              <h3>{{ section.heading }}</h3>
              @for (row of section.rows; track row.connId + row.sessionId) {
                <a
                  class="entry"
                  [routerLink]="['/c', row.connId, 'd', row.cwd, 's', row.sessionId]"
                >
                  @if (section.kind === 'needs') {
                    <span class="entry-icon dot warn attention" aria-label="Needs input"></span>
                  } @else if (section.kind === 'running') {
                    <span class="entry-icon spinner" aria-label="Running"></span>
                  }
                  <span class="entry-title ellipsis grow">{{ row.title || 'Untitled' }}</span>
                  <span class="entry-meta faint">
                    {{ row.connName }} · {{ folderOf(row.cwd) }}
                    @let age = relativeTime(row.updatedAt, now());
                    @if (age) {
                      · {{ age }}
                    }
                  </span>
                </a>
              }
            </section>
          }
        }
        @if (startIn().length > 0) {
          <section class="list start">
            <h3>Start in…</h3>
            @for (row of startIn(); track startTrackKey(row)) {
              @if (row.eligible.length === 1) {
                <a class="entry" [routerLink]="['/c', row.eligible[0].id, 'd', row.cwd, 'new']">
                  <app-icon class="entry-icon" name="plus" [size]="13" />
                  <span class="entry-title ellipsis grow" [title]="row.cwd">{{ row.label }}</span>
                  <span class="entry-meta faint">
                    {{ row.eligible[0].config.name }}
                    @if (row.lastActivity) {
                      · {{ relativeTime(row.lastActivity, now()) }}
                    }
                  </span>
                </a>
              } @else if (row.eligible.length > 1) {
                <button
                  type="button"
                  class="entry start-btn"
                  (click)="chooseConnection(row, $event)"
                >
                  <app-icon class="entry-icon" name="plus" [size]="13" />
                  <span class="entry-title ellipsis grow" [title]="row.cwd">{{ row.label }}</span>
                  <span class="entry-meta faint">
                    {{ row.hostAlias }}
                    @if (row.lastActivity) {
                      · {{ relativeTime(row.lastActivity, now()) }}
                    }
                  </span>
                </button>
              }
            }
          </section>
        }
        @if (recentSessions().length === 0 && startIn().length === 0) {
          <p class="muted">
            No sessions yet. Choose a host in Sessions and select “New session in…” to get started.
          </p>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: flex;
      height: 100%;
      align-items: safe center;
      justify-content: center;
      overflow-y: auto;
    }
    .onboard {
      max-width: 560px;
      padding: var(--pad-xl, 32px);
      display: flex;
      flex-direction: column;
      gap: var(--pad-md);
      text-align: center;
    }
    .logo {
      margin: 0 auto;
      color: var(--text-muted);
    }
    h1 {
      margin: 0;
      font-size: 22px;
    }
    .lede {
      font-size: 15px;
      margin: 0;
    }
    p {
      margin: 0;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--pad-md);
      justify-content: center;
      margin: var(--pad-md) 0;
    }
    .small {
      font-size: 12px;
    }
    .home {
      display: flex;
      flex-direction: column;
      gap: var(--pad-lg);
      padding: var(--pad-xl, 32px);
      width: 100%;
      max-width: 560px;
    }
    .list {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .list h3 {
      margin: 0 0 2px;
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
      padding: 7px 10px;
      border-radius: var(--radius-sm);
      text-decoration: none;
      color: var(--text);
    }
    .start-btn {
      width: 100%;
      text-align: start;
      cursor: pointer;
    }
    .entry:hover {
      background: var(--bg-hover);
    }
    .entry app-icon {
      flex: none;
      color: var(--text-muted);
    }
    .entry-meta {
      flex: none;
      max-width: 50%;
      overflow-wrap: anywhere;
      color: var(--text-faint);
      font-size: 11px;
      text-align: end;
    }
    @media (width <= 600px) {
      .entry {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 2px 0;
      }
      .entry-icon {
        grid-area: 1 / 1;
        align-self: start;
        margin-block-start: 3px;
        margin-inline-end: 8px;
      }
      .entry-title,
      .entry-meta {
        grid-column: 2;
        overflow-wrap: anywhere;
      }
      .entry-title {
        overflow: visible;
        white-space: normal;
      }
      .entry-meta {
        max-width: none;
        text-align: start;
      }
    }
  `,
})
export class LandingPage {
  private readonly connections = inject(ConnectionService);
  private readonly sessionStore = inject(SessionStore);
  private readonly menu = inject(MenuService);
  private readonly router = inject(Router);

  readonly runtimes = this.connections.runtimes;

  /** Ticks once a minute so the relative times stay current. */
  readonly now = signal(Date.now());

  /** Every listed session of every connection, newest first. */
  private readonly allSessions = computed<HomeSession[]>(() => {
    const rows: HomeSession[] = [];
    for (const runtime of this.runtimes()) {
      for (const session of runtime.sessions()) {
        rows.push({
          connId: runtime.id,
          connName: runtime.config.name,
          sessionId: session.sessionId,
          title: session.title ?? null,
          cwd: session.cwd,
          updatedAt: session.updatedAt ?? null,
        });
      }
    }
    return rows.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  });

  /**
   * The sessions waiting on this browser, newest first. A session's state is
   * the last thing its connection heard — a reported `requires_action` or a
   * request the agent holds for a view that left — or, for the session this
   * tab has open, its own model.
   */
  private readonly needsInput = computed(() =>
    this.allSessions().filter((row) => this.sessionNeedsInput(row.connId, row.sessionId)),
  );

  private readonly running = computed(() =>
    this.allSessions().filter((row) => this.sessionRunning(row.connId, row.sessionId)),
  );

  readonly recentSessions = computed(() => this.allSessions().slice(0, 8));

  readonly sessionLists = computed(() => [
    { kind: 'needs', heading: 'Needs input', rows: this.needsInput() },
    { kind: 'running', heading: 'Running', rows: this.running() },
    { kind: 'recent', heading: 'Recent', rows: this.recentSessions() },
  ]);

  /**
   * The most recently used host directories, one shortcut per host and folder.
   * This is where the by-recency ordering the rail's tree does not carry lives
   * (`docs/decisions/one-rail-layout.md`).
   */
  readonly startIn = computed<HomeDirectory[]>(() => {
    const dirs: HomeDirectory[] = [];
    for (const host of this.connections.hosts()) {
      const eligible = enabledHostRuntimes(host.runtimes);
      if (eligible.length === 0) continue;
      for (const project of host.projects) {
        dirs.push({
          hostAlias: host.alias,
          cwd: project.cwd,
          label: project.label,
          lastActivity: project.lastActivity,
          eligible,
        });
      }
    }
    return dirs
      .sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? ''))
      .slice(0, 6);
  });

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  startTrackKey(row: HomeDirectory): string {
    return `${row.hostAlias}\u0000${row.cwd}`;
  }

  chooseConnection(row: HomeDirectory, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.menu.open(event.currentTarget as HTMLElement, [
      { heading: `New session on ${row.hostAlias}` },
      ...row.eligible.map((runtime) => {
        const info = runtime.agentInfo();
        const hint = info ? (info.title ?? info.name) : runtime.status();
        return {
          label: runtime.config.name,
          hint,
          icon: 'plus',
          action: () => void this.router.navigate(['/c', runtime.id, 'd', row.cwd, 'new']),
        };
      }),
    ]);
  }

  private runtimeOf(connId: string): ConnectionRuntime | undefined {
    return this.runtimes().find((runtime) => runtime.id === connId);
  }

  private sessionNeedsInput(connId: string, sessionId: string): boolean {
    const open = this.sessionStore.current();
    if (open && open.connection.id === connId && open.sessionId === sessionId) {
      return open.model.pending().length > 0;
    }
    const runtime = this.runtimeOf(connId);
    return (
      !!runtime &&
      (runtime.hasHeldRequests(sessionId) ||
        runtime.activityOf(sessionId)?.state === 'requires_action')
    );
  }

  private sessionRunning(connId: string, sessionId: string): boolean {
    const open = this.sessionStore.current();
    if (open && open.connection.id === connId && open.sessionId === sessionId) {
      return open.model.state().activity === 'running';
    }
    return this.runtimeOf(connId)?.activityOf(sessionId)?.state === 'running';
  }

  protected readonly relativeTime = relativeTime;

  protected folderOf(cwd: string): string {
    const parts = cwd.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? cwd;
  }
}
