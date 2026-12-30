/**
 * The routed session screen. It follows the route reactively, so moving
 * between sessions swaps the open session without rebuilding the shell, and
 * renders whichever state the store is in: an open error with Retry, the
 * session, or opening.
 *
 * The route carries the session's full address — connection, working
 * directory, session id — so nothing is looked up to open it.
 *
 * The last complete transcript stays on screen during recovery. The rail
 * shows automatic reconnects; the session only shows a banner on failure.
 */
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
} from '@angular/core';
import { BreakpointObserver } from '@angular/cdk/layout';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { SessionStore } from '../../core/state/session.store';
import { SessionHeader } from './header/header';
import { Transcript } from './transcript/transcript';
import { Composer } from './composer/composer';
import { WorkStrip } from './work-strip/work-strip';
import { PlanPanel } from './plan-panel/plan-panel';
import { Icon } from '../../ui/icon';
import { AttentionService } from './attention';

@Component({
  selector: 'app-session-page',
  imports: [RouterLink, SessionHeader, Transcript, Composer, PlanPanel, WorkStrip, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (initialError(); as error) {
      <div class="pane-error">
        <app-icon name="error" [size]="20" />
        <h2>{{ error.title }}</h2>
        @if (error.detail) {
          <p class="muted">{{ error.detail }}</p>
        }
        <div class="row">
          <button type="button" class="btn" (click)="retry()">Retry</button>
          <a class="btn" routerLink="/">All sessions</a>
        </div>
      </div>
    } @else if (sessionStore.current(); as open) {
      <div class="session">
        @if (recoveryError(); as error) {
          <div class="banner">
            <span class="grow" role="alert"
              >{{ error.title }}
              @if (error.detail) {
                — {{ error.detail }}
              }
            </span>
            @if (open.connection.status() !== 'disabled') {
              <button type="button" class="btn small" (click)="retry()">Retry</button>
            }
          </div>
        }
        <app-session-header [transcriptControls]="compact() ? transcript.controls() : undefined" />
        <app-transcript
          #transcript
          [model]="open.model"
          [generation]="open.generation"
          [connectionId]="open.connection.id"
          [controlsInHeader]="compact()"
        />
        <app-work-strip [model]="open.model" />
        <app-plan-panel [model]="open.model" />
        <app-composer [model]="open.model" [compact]="compact()" />
      </div>
    } @else {
      <div class="pane-status">Opening session…</div>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
    }
    .session {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
    }
    .pane-status,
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
      max-width: 46ch;
      text-align: center;
    }
    .banner {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px var(--pad-lg);
      background: var(--warn-soft);
      color: var(--warn);
      font-size: 12.5px;
      flex: none;
      overflow-wrap: anywhere;
    }
  `,
})
export class SessionPage {
  private readonly route = inject(ActivatedRoute);
  readonly sessionStore = inject(SessionStore);
  private readonly attention = inject(AttentionService);
  private readonly compactViewport = toSignal(
    inject(BreakpointObserver).observe('(width <= 600px)'),
  );
  protected readonly compact = computed(() => this.compactViewport()?.matches ?? false);

  protected readonly initialError = computed(() => {
    const error = this.sessionStore.openError();
    return error?.keepSession ? null : error;
  });

  protected readonly recoveryError = computed(() => {
    const error = this.sessionStore.openError();
    if (error?.keepSession) return error;
    const open = this.sessionStore.current();
    if (!open || open.model.phase() === 'ready') return null;
    switch (open.connection.status()) {
      case 'error':
        return { title: 'Could not reconnect', detail: open.connection.errorText() };
      case 'auth-required':
        return {
          title: 'Authentication required',
          detail: 'See the Connections section of Settings.',
        };
      case 'disabled':
        return { title: 'Connection disabled' };
      default:
        return null;
    }
  });

  private readonly params = toSignal(this.route.paramMap, {
    initialValue: this.route.snapshot.paramMap,
  });

  constructor() {
    // Session-to-session navigation reuses this page and releases in open().
    inject(DestroyRef).onDestroy(() => this.sessionStore.release());
    effect(() => {
      const params = this.params();
      const connectionId = params.get('connectionId');
      const sessionId = params.get('sessionId');
      const cwd = params.get('cwd');
      if (connectionId && sessionId && cwd) {
        void this.sessionStore.open(connectionId, sessionId, cwd);
      }
    });
    this.attention.track(this.sessionStore.current);
  }

  retry(): void {
    void this.sessionStore.retryOpen();
  }
}
