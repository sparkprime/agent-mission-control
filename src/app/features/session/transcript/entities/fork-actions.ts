/**
 * The hover actions on a transcript entity that a fork cursor names. `after`
 * is a cursor anchored just after the entity: forking there copies the
 * conversation through it. `before`, on the user's own message, is the edit
 * position — the fork omits the message and its text seeds the copy's draft,
 * so the composer opens ready for the replacement. The transcript places
 * this component (and owns the reveal-on-hover styling); the store owns the
 * fork itself, and the route to the copy is built here, as the header's fork
 * action builds its own.
 */
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import type { MessageEntity, SessionCursor } from '../../../../core/acp/model/types';
import { Icon } from '../../../../ui/icon';
import { SessionStore } from '../../../../core/state/session.store';

@Component({
  selector: 'app-fork-actions',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="actions">
      @if (before(); as cursor) {
        <button
          type="button"
          (click)="editAt(cursor, $event)"
          title="Copy the conversation up to here and retype this message"
        >
          <app-icon name="edit" [size]="12" />
          Edit message
        </button>
      }
      @if (after(); as cursor) {
        <button
          type="button"
          (click)="forkAt(cursor, $event)"
          title="Copy the conversation through here into a new session"
        >
          <app-icon name="fork" [size]="12" />
          Fork from here
        </button>
      }
    </span>
  `,
  styles: `
    .actions {
      display: flex;
      gap: 4px;
    }
    button {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      font-size: 11px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--bg-raised);
      color: var(--text-muted);
      box-shadow: var(--shadow-sm);
      white-space: nowrap;
    }
    button:hover {
      color: var(--text);
      border-color: var(--border-strong);
    }
  `,
})
export class ForkActions {
  /** A cursor anchored after this entity, when the agent offers forking there. */
  readonly after = input<SessionCursor | null>(null);
  /** A cursor anchored before this entity (the edit position, user messages only). */
  readonly before = input<SessionCursor | null>(null);
  /** The user message an edit fork replaces; its text seeds the copy's draft. */
  readonly message = input<MessageEntity | null>(null);

  private readonly sessionStore = inject(SessionStore);
  private readonly router = inject(Router);

  forkAt(cursor: SessionCursor, event: Event): void {
    event.stopPropagation();
    void this.sessionStore.fork(cursor.id).then((id) => {
      if (id) this.openForked(id);
    });
  }

  editAt(cursor: SessionCursor, event: Event): void {
    event.stopPropagation();
    const text = (this.message()?.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => (block as { text: string }).text)
      .join('\n\n');
    void this.sessionStore.forkForEdit(cursor.id, text).then((id) => {
      if (id) this.openForked(id);
    });
  }

  /** The fork's own route: the open session's connection and cwd address it. */
  private openForked(sessionId: string): void {
    const open = this.sessionStore.current();
    if (!open) return;
    void this.router.navigate(['/c', open.connection.id, 'd', open.cwd, 's', sessionId]);
  }
}
