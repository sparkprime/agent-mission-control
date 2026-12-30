/**
 * `/c/:connectionId/d/:cwd/new`: creates a session, then redirects to its
 * route or shows the creation error.
 */
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { SessionStore } from '../../core/state/session.store';

@Component({
  selector: 'app-new-session-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error(); as failure) {
      <div class="pane-error" role="alert">
        <h2>{{ failure.title }}</h2>
        @if (failure.detail) {
          <p>{{ failure.detail }}</p>
        }
      </div>
    } @else {
      <div class="pane-status"><span class="spinner"></span> Creating session…</div>
    }
  `,
  styles: `
    :host {
      display: flex;
      height: 100%;
      align-items: center;
      justify-content: center;
    }
    .pane-status {
      display: flex;
      align-items: center;
      gap: 10px;
      color: var(--text-muted);
    }
    .pane-error {
      padding: var(--pad-lg);
      overflow-wrap: anywhere;
      text-align: center;
    }
  `,
})
export class NewSessionPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly sessionStore = inject(SessionStore);
  protected readonly error = signal<{ title: string; detail?: string } | null>(null);

  constructor() {
    // One-shot by design: this transient page creates exactly one session
    // and navigates to it. A reactive effect over the route's param
    // observables would loop: every navigation — including this page's own
    // redirect — emits fresh ParamMap objects, re-running the effect and
    // starting session after session until the tab runs out of memory.
    const connectionId = this.route.snapshot.paramMap.get('connectionId');
    const cwd = this.route.snapshot.paramMap.get('cwd');
    if (!connectionId || !cwd) return;
    void this.sessionStore.startNew(connectionId, cwd).then((sessionId) => {
      if (sessionId) {
        // Back returns to the page that started the session, not the creation route.
        void this.router.navigate(['/c', connectionId, 'd', cwd, 's', sessionId], {
          replaceUrl: true,
        });
      } else {
        this.error.set(this.sessionStore.openError() ?? { title: 'Could not create the session' });
      }
    });
  }
}
