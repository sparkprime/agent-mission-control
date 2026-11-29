/**
 * Owns `document.title`, and is the only code that writes it. The title leads
 * with the leaf of what the screen shows — the open session's title, else the
 * project folder, else the connection name — because a tab strip truncates the
 * end of a title: the identifying part comes first, the brand last
 * ("<leaf> — Mission Control").
 *
 * Writing the title from live state also serves the hidden-tab flags: the
 * attention prefix ("⚠ Input needed · ", "✓ Done · ") is composed here on top
 * of the leaf as it is right now, so a rename or `session_info_update` during
 * a flagged tab shows through instead of a copy captured when the flag went
 * up. `features/session/attention.ts` owns the favicon and notifications.
 */
import { computed, effect, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRouteSnapshot, NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { ConnectionService } from '../../core/state/connection.service';
import { normalizeCwd } from '../../core/state/project-index';
import { SessionStore } from '../../core/state/session.store';
import { AttentionService } from '../session/attention';

const BRAND = 'Mission Control';

/** What the title needs from the matched route. */
interface Page {
  /** The route's `path` pattern, e.g. `'c/:connectionId/d/:cwd/s/:sessionId'`. */
  path: string;
  params: Record<string, string>;
}

@Injectable({ providedIn: 'root' })
export class PageTitle {
  private readonly router = inject(Router);
  private readonly connections = inject(ConnectionService);
  private readonly sessions = inject(SessionStore);
  private readonly attention = inject(AttentionService);

  private readonly navigated = toSignal(
    this.router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd)),
    { initialValue: null },
  );

  /** The route matched by the last completed navigation, primary outlet. */
  private readonly page = computed<Page | null>(() => {
    this.navigated(); // recompute once per navigation
    return this.readPage();
  });

  /** The title without any attention flag: the leaf, then the brand. */
  private readonly titled = computed(() => {
    const page = this.page();
    const leaf = page ? this.leaf(page) : null;
    return leaf ? `${leaf} — ${BRAND}` : BRAND;
  });

  constructor() {
    effect(() => {
      if (typeof document === 'undefined') return;
      const attention = this.attention.attention();
      const flag =
        attention === 'input' ? '⚠ Input needed · ' : attention === 'done' ? '✓ Done · ' : '';
      document.title = `${flag}${this.titled()}`;
    });
  }

  private readPage(): Page | null {
    let node: ActivatedRouteSnapshot = this.router.routerState.snapshot.root;
    while (node.children.length > 0) {
      const next = node.children.find((child) => child.outlet === 'primary');
      if (!next) return null;
      node = next;
    }
    return {
      path: node.routeConfig?.path ?? node.url.map((s) => s.path).join('/'),
      params: node.params as Record<string, string>,
    };
  }

  /** The leaf of what the screen shows, or null when there is none. */
  private leaf(page: Page): string | null {
    switch (page.path) {
      case 'c/:connectionId/d/:cwd/s/:sessionId':
        // While the session is still opening (or failed to), the project or
        // connection named in the URL is the best leaf there is.
        return this.sessionLeaf(page) ?? this.browseLeaf(page);
      case 'c/:connectionId':
      case 'c/:connectionId/d/:cwd':
        return this.browseLeaf(page);
      case 'c/:connectionId/d/:cwd/new':
        return 'New session';
      case 'connections':
        return 'Connections';
      case 'connections/add-project/:connectionId':
        return 'Add project';
      case 'settings':
        return 'Settings';
      default:
        return null; // the landing route has no leaf
    }
  }

  /** The open session's title, with the session header's fallback chain. */
  private sessionLeaf(page: Page): string | null {
    const open = this.sessions.current();
    if (!open || open.sessionId !== page.params['sessionId']) return null;
    const { title } = open.model.state().info;
    if (title !== undefined) return title ?? 'Untitled';
    return (
      open.connection.sessions().find((session) => session.sessionId === open.sessionId)?.title ??
      'Untitled'
    );
  }

  /** The project's rail label, else the connection's name. */
  private browseLeaf(page: Page): string | null {
    const runtime = this.connections.get(page.params['connectionId']);
    if (!runtime) return null;
    const raw = page.params['cwd'];
    const cwd = raw ? normalizeCwd(raw) : '';
    if (!cwd) return runtime.config.name;
    return runtime.projects().find((p) => p.cwd === cwd)?.label ?? folderOf(cwd);
  }
}

function folderOf(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}
