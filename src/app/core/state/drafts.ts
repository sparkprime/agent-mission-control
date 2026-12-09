/**
 * The composer's unsent content, per session: the draft text and the image
 * attachments queued with it.
 *
 * The text lives in the shared document (`PersistedDoc.drafts`, written
 * through `ConnectionService` like the other shared caches), so it survives
 * a reload and every tab of this browser sees the same words; two tabs typing
 * in one session disagree in write order, and last write wins. The
 * attachments stay in this tab's memory — base64 images would eat the
 * storage quota — so they are lost with the tab, and the composer says so at
 * unload. Nothing here is the agent's: ACP holds a session's words only once
 * they are sent (`docs/decisions/persisted-drafts.md`).
 *
 * The store is why a never-prompted session with unsent content is not
 * deleted on leave (`SessionStore.release`): the session is the draft's
 * place to come back to, and the row that stays in the rail is the reminder
 * that it is there. A draft is cleared when its message is sent
 * (`features/session/composer/composer.ts`) and when the session is known
 * gone — deleted from the rail, deleted on the agent (an open that answers
 * `session not found`), or its connection removed (with the connection's
 * other caches).
 */
import { inject, Injectable } from '@angular/core';
import { ConnectionService } from './connection.service';

/** An image queued with the draft, base64-encoded unchanged. */
export interface Attachment {
  id: string;
  mimeType: string;
  data: string;
  name: string;
  size: number;
}

/** Composer drafts: text persisted in the shared document, images in memory. */
@Injectable({ providedIn: 'root' })
export class DraftStore {
  private readonly connections = inject(ConnectionService);
  /** Queued images per session, this tab only. */
  private readonly attachments = new Map<string, Attachment[]>();

  private key(connId: string, sessionId: string): string {
    return `${connId}:${sessionId}`;
  }

  /**
   * The session's unsent text; '' when the composer is empty. Read through
   * the shared document, so a binding that reads it follows another tab's
   * writes.
   */
  get(connId: string, sessionId: string): string {
    return this.connections.cachedDraft(connId, sessionId);
  }

  set(connId: string, sessionId: string, text: string): void {
    this.connections.persistDraft(connId, sessionId, text);
  }

  /** The images queued with the session's draft, this tab only. */
  getAttachments(connId: string, sessionId: string): Attachment[] {
    return this.attachments.get(this.key(connId, sessionId)) ?? [];
  }

  setAttachments(connId: string, sessionId: string, list: Attachment[]): void {
    const key = this.key(connId, sessionId);
    if (list.length) this.attachments.set(key, list);
    else this.attachments.delete(key);
  }

  /**
   * Whether the session holds unsent content: text in the shared document or
   * images queued in this tab. A never-prompted session this is true for is
   * kept on leave rather than deleted.
   */
  hasDraft(connId: string, sessionId: string): boolean {
    return this.get(connId, sessionId) !== '' || this.getAttachments(connId, sessionId).length > 0;
  }

  /** Drop the session's draft entirely — for a session known to be gone. */
  clear(connId: string, sessionId: string): void {
    this.set(connId, sessionId, '');
    this.setAttachments(connId, sessionId, []);
  }
}
