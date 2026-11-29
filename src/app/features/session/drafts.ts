/**
 * Unsent composer text, kept per session in memory only (a reload loses it),
 * and the route guard that asks before leaving a session that has some.
 */
import { inject, Injectable } from '@angular/core';
import { SessionStore } from '../../core/state/session.store';

/** Composer drafts, in memory only: reloading the page loses them. */
@Injectable({ providedIn: 'root' })
export class DraftStore {
  private readonly drafts = new Map<string, string>();

  key(connId: string, sessionId: string): string {
    return `${connId}:${sessionId}`;
  }

  get(connId: string, sessionId: string): string {
    return this.drafts.get(this.key(connId, sessionId)) ?? '';
  }

  set(connId: string, sessionId: string, text: string): void {
    const key = this.key(connId, sessionId);
    if (text) this.drafts.set(key, text);
    else this.drafts.delete(key);
  }

  /** Asks before navigating away from a non-empty draft. */
  confirmLeave(connId: string, sessionId: string): boolean {
    if (!this.get(connId, sessionId)) return true;
    return (
      typeof window === 'undefined' ||
      window.confirm('Leave this session? Your unsent message will be lost.')
    );
  }
}

/**
 * `canDeactivate` guard for the session route: leaving the open session with
 * an unsent draft asks first. It covers in-app navigation only; closing or
 * reloading the tab is not guarded. See `DraftStore.confirmLeave`.
 */
export const draftGuard = () => {
  const sessionStore = inject(SessionStore);
  const drafts = inject(DraftStore);
  const current = sessionStore.current();
  if (!current) return true;
  return drafts.confirmLeave(current.connection.id, current.sessionId);
};
