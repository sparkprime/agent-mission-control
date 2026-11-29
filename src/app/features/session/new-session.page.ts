/**
 * `/c/:connectionId/d/:cwd/new`: creates a session, then redirects to its
 * route. This is the only route that creates one.
 */
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { SessionStore } from '../../core/state/session.store';

@Component({
  selector: 'app-new-session-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ` <div class="pane-status"><span class="spinner"></span> Creating session…</div> `,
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
  `,
})
export class NewSessionPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly sessionStore = inject(SessionStore);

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
        void this.router.navigate(['/c', connectionId, 'd', cwd, 's', sessionId]);
      }
    });
  }
}
