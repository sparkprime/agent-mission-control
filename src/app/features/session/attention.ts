/**
 * Hidden-tab attention. When the open session needs input (a permission or
 * elicitation request is pending) or finishes a turn while the tab is in the
 * background, the favicon becomes a coloured dot (amber for input, green for
 * done) and a browser notification may be shown. Both signs clear when the
 * tab becomes visible again. The title prefix is not written here: the
 * `attention` signal is exposed for `features/shell/title.ts`, which owns the
 * document title and composes the prefix over the live title.
 *
 * Only transitions count: the first state observed, and any change while the
 * tab is visible, never flag. "Done" means activity returned to idle
 * on a session that has entries. Notifications need the `notifications`
 * preference and a permission the browser already granted (the Settings page
 * asks for it), and are limited to one per 30 seconds.
 *
 * This only watches the session this tab shows. A request for a session no
 * view shows is held by its connection until one opens it
 * (`core/state/connection-runtime.ts`); it does not flag the tab.
 */
import { effect, inject, Injectable, signal, Injector } from '@angular/core';
import type { WritableSignal } from '@angular/core';
import type { OpenSession } from '../../core/state/session.store';
import { PersistenceStore } from '../../core/persistence/local-storage';

@Injectable({ providedIn: 'root' })
export class AttentionService {
  private readonly persistence = inject(PersistenceStore);
  private readonly injector = inject(Injector);

  /** What the tab is flagged for; read by the page title to prefix the title. */
  readonly attention = signal<'input' | 'done' | null>(null);
  private readonly open = signal<WritableSignal<OpenSession | null> | null>(null);
  private readonly dirty = signal(false);

  private readonly baseFavicon = typeof document !== 'undefined' ? 'favicon.ico' : '';
  private lastState = '';
  private notified = false;

  /** Called once by the session page with the store's current-session signal. */
  track(current: WritableSignal<OpenSession | null>): void {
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
  }

  private flag(kind: 'input' | 'done'): void {
    this.attention.set(kind);
    this.dirty.set(true);
    if (typeof document === 'undefined') return;
    this.badgeFavicon(kind);
  }

  private clear(): void {
    if (!this.dirty()) return;
    this.dirty.set(false);
    this.attention.set(null);
    if (typeof document === 'undefined') return;
    this.restoreFavicon();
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

  private badgeFavicon(kind: 'input' | 'done'): void {
    const link = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
    if (!link) return;
    const color = kind === 'input' ? '#b06e00' : '#1d7a3e';
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(16, 16, 14, 0, 2 * Math.PI);
    ctx.fill();
    link.href = canvas.toDataURL('image/png');
  }

  private restoreFavicon(): void {
    const link = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
    if (link) link.href = this.baseFavicon;
  }
}
