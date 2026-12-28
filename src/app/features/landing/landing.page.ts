import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { ConnectionService } from '../../core/state/connection.service';
import type { ConnectionRuntime } from '../../core/state/connection-runtime';
import { SessionStore } from '../../core/state/session.store';
import { relativeTime } from '../../ui/format';
import { Icon } from '../../ui/icon';

/** What a row that opens a session needs of its summary. */
interface HomeSession {
  connId: string;
  connName: string;
  sessionId: string;
  title: string | null;
  cwd: string;
  updatedAt: string | null;
}

/** One directory of the "Start in…" list. */
interface HomeDirectory {
  connId: string;
  connName: string;
  cwd: string;
  label: string;
  lastActivity: string | null;
}

/**
 * Routed at `/`: the home page. It answers the two questions a return visit
 * asks — what needs me, and where do I pick up — before anything else: the
 * sessions that need input or are running head the page, recent sessions
 * follow, and "Start in…" offers the most recently used directories as
 * one-click starts. With no connections yet, it is the onboarding pane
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
        @if (needsInput().length > 0) {
          <section class="list attention needs">
            <h3>Needs input</h3>
            @for (row of needsInput(); track row.connId + row.sessionId) {
              <a class="entry" [routerLink]="['/c', row.connId, 'd', row.cwd, 's', row.sessionId]">
                <span class="dot warn attention" aria-label="Needs input"></span>
                <span class="ellipsis grow">{{ row.title || 'Untitled' }}</span>
                <span class="faint">{{ row.connName }} · {{ folderOf(row.cwd) }}</span>
              </a>
            }
          </section>
        }
        @if (running().length > 0) {
          <section class="list running">
            <h3>Running</h3>
            @for (row of running(); track row.connId + row.sessionId) {
              <a class="entry" [routerLink]="['/c', row.connId, 'd', row.cwd, 's', row.sessionId]">
                <span class="spinner" aria-label="Running"></span>
                <span class="ellipsis grow">{{ row.title || 'Untitled' }}</span>
                <span class="faint">{{ row.connName }} · {{ folderOf(row.cwd) }}</span>
              </a>
            }
          </section>
        }
        @if (recentSessions().length > 0) {
          <section class="list recent">
            <h3>Recent</h3>
            @for (row of recentSessions(); track row.connId + row.sessionId) {
              <a class="entry" [routerLink]="['/c', row.connId, 'd', row.cwd, 's', row.sessionId]">
                <span class="ellipsis grow">{{ row.title || 'Untitled' }}</span>
                <span class="faint">
                  {{ row.connName }} · {{ folderOf(row.cwd) }} ·
                  {{ row.updatedAt ? relativeTime(row.updatedAt, now()) : '' }}
                </span>
              </a>
            }
          </section>
        }
        @if (startIn().length > 0) {
          <section class="list start">
            <h3>Start in…</h3>
            @for (row of startIn(); track row.connId + row.cwd) {
              <a class="entry" [routerLink]="['/c', row.connId, 'd', row.cwd, 'new']">
                <app-icon name="plus" [size]="13" />
                <span class="ellipsis grow" [title]="row.cwd">{{ row.label }}</span>
                <span class="faint">
                  {{ row.connName }}
                  @if (row.lastActivity) {
                    · {{ relativeTime(row.lastActivity, now()) }}
                  }
                </span>
              </a>
            }
          </section>
        }
        @if (recentSessions().length === 0 && startIn().length === 0) {
          <p class="muted">No sessions yet. Start one in a directory, or add a project.</p>
        }
        @if (runtimes().length > 0) {
          <section class="list connections">
            <h3>All directories</h3>
            @for (runtime of runtimes(); track runtime.id) {
              <a class="entry" [routerLink]="['/c', runtime.id]">
                <app-icon name="folder" [size]="13" />
                <span class="ellipsis grow">{{ runtime.config.name }}</span>
                <span class="faint">Browse</span>
              </a>
            }
          </section>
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
    .entry:hover {
      background: var(--bg-hover);
    }
    .entry app-icon {
      flex: none;
      color: var(--text-muted);
    }
    .entry .faint {
      flex: none;
      max-width: 50%;
      overflow-wrap: anywhere;
      color: var(--text-faint);
      font-size: 11px;
      text-align: end;
    }
  `,
})
export class LandingPage {
  private readonly connections = inject(ConnectionService);
  private readonly sessionStore = inject(SessionStore);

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
  readonly needsInput = computed(() =>
    this.allSessions().filter((row) => this.sessionNeedsInput(row.connId, row.sessionId)),
  );

  readonly running = computed(() =>
    this.allSessions().filter((row) => this.sessionRunning(row.connId, row.sessionId)),
  );

  readonly recentSessions = computed(() => this.allSessions().slice(0, 8));

  /**
   * The most recently used directories, each a one-click start. This is
   * where the by-recency ordering the rail's tree does not carry survives
   * `docs/decisions/one-rail-layout.md`.
   */
  readonly startIn = computed<HomeDirectory[]>(() => {
    const dirs: HomeDirectory[] = [];
    for (const runtime of this.runtimes()) {
      for (const project of runtime.projects()) {
        dirs.push({
          connId: runtime.id,
          connName: runtime.config.name,
          cwd: project.cwd,
          label: project.label,
          lastActivity: project.lastActivity,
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
