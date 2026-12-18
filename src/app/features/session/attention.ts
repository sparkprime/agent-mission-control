/**
 * Two tab-strip signs, owned here because both read the session this tab
 * shows:
 *
 * The favicon is a live status badge, painted whether the tab is visible or
 * not: it only informs, and "busy" is a continuous state, so a turn already
 * running when the tab goes to the background still shows. Three looks,
 * switched by swapping the `link[rel~='icon']` hrefs between variants that
 * `scripts/icons/build-icons.mjs` generates from the same source as every
 * other icon (the palette lives there, not in a canvas badge): a green
 * satellite while a turn runs, red when the last turn stopped uncleanly (any
 * stop reason but `end_turn`, all one red: the header pill and transcript
 * carry the specific reason), the standard amber satellite otherwise — idle, a
 * pending request, or no session open. "Needs you" is the unmarked state: the
 * icon answers "is it busy?", and the title prefix tells input from done. The
 * next turn clears red by itself, because the running report resets the stop
 * reason.
 *
 * The title prefix and the browser notification are hidden-tab attention
 * flags, and only transitions count: the first state observed, and any
 * change while the tab is visible, never flag. "Done" means activity
 * returned to idle on a session that has entries. The `attention` signal is
 * exposed for `features/shell/title.ts`, which owns the document title and
 * composes the prefix over the live title. The notification needs the
 * `notifications` preference and a permission the browser already granted
 * (the Settings page asks for it), and is limited to one per 30 seconds.
 *
 * A request for a session no view shows is held by its connection until one
 * opens it (`core/state/connection-runtime.ts`); it does not flag the tab.
 */
import { effect, inject, Injectable, signal, Injector } from '@angular/core';
import type { WritableSignal } from '@angular/core';
import type { OpenSession } from '../../core/state/session.store';
import { PersistenceStore } from '../../core/persistence/local-storage';

/** A status variant of the tab icon; `null` is the standard one. */
type FaviconStatus = 'busy' | 'error' | null;

@Injectable({ providedIn: 'root' })
export class AttentionService {
  private readonly persistence = inject(PersistenceStore);
  private readonly injector = inject(Injector);

  /** What the tab is flagged for; read by the page title to prefix the title. */
  readonly attention = signal<'input' | 'done' | null>(null);
  private readonly open = signal<WritableSignal<OpenSession | null> | null>(null);
  private readonly dirty = signal(false);

  private lastState = '';
  private notified = false;

  /**
   * Called by the session page with the store's current-session signal. The
   * page is constructed on every visit to the session route, so an already
   * tracked signal returns rather than stacking a second set of listeners
   * and effects.
   */
  track(current: WritableSignal<OpenSession | null>): void {
    if (this.open() === current) return;
    this.open.set(current);
    if (typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          this.clear();
        }
      });
    }
    effect(
      () => {
        const currentSignal = this.open();
        if (!currentSignal) return;
        const open = currentSignal();
        if (!open) {
          this.clear();
          return;
        }
        const pending = open.model.pending().length;
        const activity = open.model.state().activity;
        const state =
          pending > 0
            ? `input:${pending}`
            : activity === 'idle' && open.model.entityCount() > 0
              ? 'idle'
              : activity;
        if (state === this.lastState) return;
        const changed = this.lastState !== '';
        this.lastState = state;
        if (document.visibilityState === 'visible') return;
        if (!changed) return;
        if (state.startsWith('input:')) {
          this.flag('input');
          this.notify(
            'This session needs your input',
            `${open.cwd} — ${open.model.state().info.title ?? 'session'}`,
          );
        } else if (state === 'idle') {
          this.flag('done');
          this.notify(
            'Turn finished',
            `${open.cwd} — ${open.model.state().info.title ?? 'session'}`,
          );
        }
      },
      { injector: this.injector },
    );
    effect(
      () => {
        if (typeof document === 'undefined') return;
        const open = this.open()?.() ?? null;
        this.setFavicon(open ? faviconStatus(open) : null);
      },
      { injector: this.injector },
    );
  }

  private flag(kind: 'input' | 'done'): void {
    this.attention.set(kind);
    this.dirty.set(true);
  }

  private clear(): void {
    if (!this.dirty()) return;
    this.dirty.set(false);
    this.attention.set(null);
  }

  private notify(title: string, body: string): void {
    if (!this.persistence.prefs().notifications) return;
    if (this.notified) return;
    this.notified = true;
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification(title, { body });
      }
    } catch {
      // Notifications unavailable.
    }
    setTimeout(() => (this.notified = false), 30_000);
  }

  /** Swap the tab icon to a status variant, or back to the standard one. */
  private setFavicon(status: FaviconStatus): void {
    const links = document.querySelectorAll<HTMLLinkElement>("link[rel~='icon']");
    for (const link of links) {
      const ext = link.type === 'image/svg+xml' ? 'svg' : 'ico';
      link.href = status === null ? `favicon.${ext}` : `favicon-${status}.${ext}`;
    }
  }
}

/** The variant an open session paints: attention and idle share the standard icon. */
function faviconStatus(open: OpenSession): FaviconStatus {
  if (open.model.pending().length > 0) return null;
  const { activity, stopReason } = open.model.state();
  if (activity === 'running') return 'busy';
  if (activity === 'idle' && stopReason !== null && stopReason !== 'end_turn') return 'error';
  return null;
}
