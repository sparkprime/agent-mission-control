import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { ConnectionService } from '../../core/state/connection.service';
import { effectiveHostAlias, enabledHostRuntimes } from '../../core/state/host-groups';
import { SessionStore } from '../../core/state/session.store';
import { A11yModule } from '@angular/cdk/a11y';
import { Icon } from '../../ui/icon';

/**
 * Routed at `/settings/add-project/:connectionId`. It is a modal rendered
 * in the main pane, not over the previous screen, so closing it navigates to
 * `/` rather than back.
 */
@Component({
  selector: 'app-add-project-page',
  imports: [Icon, A11yModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="modal-backdrop"></div>
    <div
      class="modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-session-title"
      cdkTrapFocus
      cdkTrapFocusAutoCapture
    >
      <div class="dialog-head">
        <app-icon name="folder" [size]="15" />
        <span class="dialog-title" id="new-session-title">
          New session on {{ hostAlias() || '…' }}
        </span>
        <button type="button" class="icon-btn" (click)="close()" aria-label="Close">
          <app-icon name="x" [size]="14" />
        </button>
      </div>
      <div class="dialog-body">
        @if (hostConnections().length > 1) {
          <label class="field">
            <span class="label-text" id="connection-label">Connection</span>
            <select
              class="input"
              aria-labelledby="connection-label"
              (change)="selectedId.set($any($event.target).value)"
            >
              @for (rt of hostConnections(); track rt.id) {
                <option [value]="rt.id" [selected]="rt.id === connection()?.id">
                  {{ rt.config.name }}
                </option>
              }
            </select>
          </label>
        }
        <label class="field">
          <span class="label-text" id="working-directory-label">
            Working directory on the agent's host
          </span>
          <input
            class="input mono"
            aria-labelledby="working-directory-label"
            aria-describedby="working-directory-hint"
            [value]="path()"
            (input)="path.set($any($event.target).value)"
            placeholder="/home/user/project"
            cdkFocusInitial
          />
          <span class="hint" id="working-directory-hint">
            Enter an absolute path. If this directory already has sessions on this host, the new
            session joins them in the sidebar.
          </span>
          @if (error(); as err) {
            <span class="hint danger-text">{{ err }}</span>
          }
        </label>
        @if (suggestions().length > 0) {
          <div class="suggestions" role="group" aria-labelledby="known-directories-label">
            <span class="faint" id="known-directories-label">Known directories:</span>
            @for (suggestion of suggestions(); track suggestion) {
              <button
                type="button"
                class="chip path"
                (click)="path.set(suggestion)"
                [title]="suggestion"
              >
                {{ suggestion }}
              </button>
            }
          </div>
        }
      </div>
      <div class="dialog-foot">
        <button type="button" class="btn" (click)="close()">Cancel</button>
        <button type="button" class="btn primary" [disabled]="!valid()" (click)="create()">
          @if (creating()) {
            <span class="spinner"></span>
          }
          Create session
        </button>
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgb(0 0 0 / 0.35);
      z-index: 50;
    }
    .modal {
      position: fixed;
      top: calc(var(--visible-height, 100dvh) * 0.12);
      left: 50%;
      transform: translateX(-50%);
      z-index: 51;
      width: min(560px, calc(100vw - 32px));
      max-height: calc(var(--visible-height, 100dvh) * 0.76);
      display: flex;
      flex-direction: column;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: 0 18px 50px rgb(0 0 0 / 0.35);
    }
    .suggestions {
      display: flex;
      flex-direction: column;
      gap: 6px;
      align-items: flex-start;
    }
    .suggestions .chip {
      cursor: pointer;
    }
    .danger-text {
      color: var(--danger);
    }
  `,
})
export class AddProjectPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly connections = inject(ConnectionService);
  private readonly sessionStore = inject(SessionStore);

  private readonly params = toSignal(this.route.paramMap, {
    initialValue: this.route.snapshot.paramMap,
  });

  readonly path = signal('');
  readonly error = signal<string | null>(null);
  readonly creating = signal(false);
  readonly selectedId = signal<string | null>(null);

  private readonly routeConnection = computed(() => {
    const id = this.params().get('connectionId');
    return id ? this.connections.get(id) : undefined;
  });

  readonly hostAlias = computed(() => {
    const rt = this.routeConnection();
    return rt ? effectiveHostAlias(rt.config) : '';
  });

  readonly hostConnections = computed(() => {
    const alias = this.hostAlias();
    if (!alias) return [];
    return enabledHostRuntimes(
      this.connections.runtimes().filter((rt) => effectiveHostAlias(rt.config) === alias),
    );
  });

  readonly connection = computed(() => {
    const chosen = this.selectedId();
    if (chosen) {
      const match = this.hostConnections().find((rt) => rt.id === chosen);
      if (match) return match;
    }
    return this.routeConnection();
  });

  /** Known working directories on this host, with the selected connection's paths first. */
  readonly suggestions = computed(() => {
    const alias = this.hostAlias();
    if (!alias) return [];
    const current = this.connection();
    const runtimes = this.connections
      .runtimes()
      .filter((runtime) => effectiveHostAlias(runtime.config) === alias && runtime !== current);
    if (current && effectiveHostAlias(current.config) === alias) runtimes.unshift(current);
    const seen = new Set<string>();
    for (const runtime of runtimes) {
      for (const session of runtime.sessions()) {
        seen.add(session.cwd);
      }
    }
    return [...seen].slice(0, 8);
  });

  valid(): boolean {
    const value = this.path().trim();
    return (
      !!this.connection() &&
      (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\'))
    );
  }

  close(): void {
    void this.router.navigate(['/']);
  }

  async create(): Promise<void> {
    const connection = this.connection();
    if (!connection) return;
    const cwd = this.path().trim();
    this.creating.set(true);
    this.error.set(null);
    const sessionId = await this.sessionStore.startNew(connection.id, cwd);
    this.creating.set(false);
    if (sessionId) {
      await this.router.navigate(['/c', connection.id, 'd', cwd, 's', sessionId]);
    } else {
      this.error.set(
        this.sessionStore.openError()?.detail ?? 'The agent rejected session/new for this path.',
      );
    }
  }
}
