import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ConnectionService } from '../../core/state/connection.service';
import { relativeTime } from '../../ui/format';
import { Icon } from '../../ui/icon';

/** Routed at `/`. */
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
      <div class="empty-pane">
        <p class="muted">Choose a session to get started.</p>
        @if (recentSessions().length > 0) {
          <div class="recents">
            <span class="faint">Recent</span>
            @for (item of recentSessions(); track item.connId + item.sessionId) {
              <a
                class="recent"
                [routerLink]="['/c', item.connId, 'd', item.cwd, 's', item.sessionId]"
              >
                <span class="ellipsis grow">{{ item.title }}</span>
                <span class="faint">{{ item.connName }} · {{ relativeTime(item.updatedAt) }}</span>
              </a>
            }
          </div>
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
    .empty-pane {
      display: flex;
      flex-direction: column;
      gap: var(--pad-lg);
      padding: var(--pad-xl, 32px);
      max-width: 480px;
      min-width: 0;
    }
    .recents {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .recent {
      display: flex;
      align-items: center;
      gap: var(--pad-md);
      padding: 6px 10px;
      border-radius: var(--radius-sm);
      text-decoration: none;
      color: var(--text);
    }
    .recent:hover {
      background: var(--bg-hover);
    }
    .recent .faint {
      max-width: 45%;
      overflow-wrap: anywhere;
      font-size: 11px;
    }
  `,
})
export class LandingPage {
  private readonly connections = inject(ConnectionService);

  readonly runtimes = this.connections.runtimes;

  /** The newest sessions across all connections: up to 5 from each, 6 overall. */
  readonly recentSessions = computed(() => {
    const items: {
      connId: string;
      connName: string;
      sessionId: string;
      title: string;
      cwd: string;
      updatedAt: string | null;
    }[] = [];
    for (const runtime of this.runtimes()) {
      for (const session of runtime.sessions().slice(0, 5)) {
        items.push({
          connId: runtime.id,
          connName: runtime.config.name,
          sessionId: session.sessionId,
          title: session.title || 'Untitled',
          cwd: session.cwd,
          updatedAt: session.updatedAt ?? null,
        });
      }
    }
    return items.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')).slice(0, 6);
  });

  protected readonly relativeTime = relativeTime;
}
