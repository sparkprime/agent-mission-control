/**
 * Unsent composer content — draft text and queued image attachments — kept
 * per session in memory only (a reload loses it), and the route guard that
 * asks before leaving a session that has some.
 */
import { inject, Injectable } from '@angular/core';
import { SessionStore } from '../../core/state/session.store';

/** An image queued with the draft, base64-encoded unchanged. */
export interface Attachment {
  id: string;
  mimeType: string;
  data: string;
  name: string;
  size: number;
}

/** Composer drafts, in memory only: reloading the page loses them. */
@Injectable({ providedIn: 'root' })
export class DraftStore {
  private readonly drafts = new Map<string, string>();
  private readonly attachments = new Map<string, Attachment[]>();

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

  /** The images queued with the session's draft. */
  getAttachments(connId: string, sessionId: string): Attachment[] {
    return this.attachments.get(this.key(connId, sessionId)) ?? [];
  }

  setAttachments(connId: string, sessionId: string, list: Attachment[]): void {
    const key = this.key(connId, sessionId);
    if (list.length) this.attachments.set(key, list);
    else this.attachments.delete(key);
  }

  /** Asks before navigating away from unsent draft text or queued images. */
  confirmLeave(connId: string, sessionId: string): boolean {
    if (!this.get(connId, sessionId) && this.getAttachments(connId, sessionId).length === 0)
      return true;
    return (
      typeof window === 'undefined' ||
      window.confirm('Leave this session? Your unsent message will be lost.')
    );
  }
}

/**
 * `canDeactivate` guard for the session route: leaving the open session with
 * an unsent draft or queued images asks first. It covers in-app navigation
 * only; closing or reloading the tab is not guarded. See
 * `DraftStore.confirmLeave`.
 */
export const draftGuard = () => {
  const sessionStore = inject(SessionStore);
  const drafts = inject(DraftStore);
  const current = sessionStore.current();
  if (!current) return true;
  return drafts.confirmLeave(current.connection.id, current.sessionId);
};
