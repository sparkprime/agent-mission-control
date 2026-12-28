/**
 * The strip above the transcript: breadcrumb (connection › project folder ›
 * title), context usage, activity pill, an actions menu, and a link that
 * starts the next session in this project. Holds no session state beyond the
 * rename editor.
 *
 * **Title.** It follows `session_info_update`. An explicit `null` from the agent
 * clears it (shown as "Untitled"); only an omitted title falls back to the
 * title in the connection's session list.
 *
 * **Rename** is offered when the agent supports `session/set_title`, and never
 * for a subagent child (its parent names it). The title crumb itself is the
 * affordance — a real button, so the keyboard reaches it too — and the menu
 * entry opens the same editor: Enter or blur sends, Escape cancels, and an
 * empty or unchanged edit is not sent, because ACP has no way to clear a
 * title. The edit is not applied optimistically: the agent persists the title
 * and its answer, possibly a normalised form of what was typed, is what the
 * crumb and the rail row then show. A failure leaves the title as the agent
 * last reported it and shows the error next to the crumbs.
 *
 * **Usage.** Once the agent sends `usage_update`, a thin bar fills with the
 * share of the context window in use — a `role="meter"`, which keeps the
 * percent in the accessibility tree without a visible label. Its tooltip
 * carries the token counts and the percent, and the session cost appears
 * beside it as a compact currency amount (`$1.13`) in whatever currency the
 * agent reports. A model opened before the agent ever reports usage (an agent
 * that replays none) starts from this browser's cached report, and the tooltip
 * then says how old that report is, so a cached number cannot pose as a fresh
 * one.
 *
 * **Activity pill.** Idle, Running, Needs input, Reconnecting… (disconnected)
 * and Activity unknown, plus the client-side Stopping… after Stop. An idle
 * session shows its last stop reason when it has one. A pending request counts
 * as Needs input even if the agent has not said so. For a subagent child the
 * pill follows the association's report (see the README one level up).
 *
 * **New session.** The "+" at the far right is a link, not a click handler:
 * it addresses the open session's own connection and `cwd` on the one route
 * that creates a session (`new-session.page.ts`), so a click starts the next
 * session in this project and middle-click or ctrl-click opens that
 * creation in a new tab.
 *
 * **On a phone** the head is one row: the shell bar above it carries the
 * navigation, so this row keeps the title, the state (its icon and colour;
 * the label reads to assistive tech and tooltips), the transcript's
 * collapse/expand tools, the actions menu and the "+". The prompt-to-prompt
 * jumps, the context meter and the cost label stay off it — keyboard and
 * tooltip affordances both.
 */
import { Location, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  TemplateRef,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { SessionStore } from '../../../core/state/session.store';
import { ConnectionService } from '../../../core/state/connection.service';
import { DraftStore } from '../../../core/state/drafts';
import { Icon } from '../../../ui/icon';
import { MenuService } from '../../../ui/menu';
import { formatCost, relativeTime, stopReasonLabel } from '../../../ui/format';

@Component({
  selector: 'app-session-header',
  imports: [RouterLink, Icon, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="head">
      @if (childOf(); as child) {
        <span class="chip sub" [title]="child.parentSessionId ? 'Child of another session' : ''"
          >Subagent</span
        >
      }
      <div class="crumbs ellipsis grow">
        <span class="crumb">{{ open()?.connection.config.name }}</span>
        <span class="crumb-sep">›</span>
        <span class="crumb">{{ folder() }}</span>
        <span class="crumb-sep">›</span>
        @if (editing()) {
          <input
            #titleInput
            class="title-edit"
            type="text"
            aria-label="Session title"
            placeholder="Untitled"
            [disabled]="renaming()"
            (keydown.enter)="commit()"
            (keydown.escape)="cancelEdit()"
            (blur)="commit()"
          />
        } @else if (canRename()) {
          <button
            type="button"
            class="crumb title title-btn"
            title="Rename session"
            (click)="startEdit()"
          >
            {{ title() || 'Untitled' }}
          </button>
        } @else {
          <span class="crumb title">{{ title() || 'Untitled' }}</span>
        }
      </div>
      @if (renameError()) {
        <span class="badge danger inline-error" role="alert">{{ renameError() }}</span>
      }
      @if (forkError()) {
        <span class="badge danger inline-error" role="alert">{{ forkError() }}</span>
      }
      @if (usage().size > 0) {
        <div
          class="usage"
          role="meter"
          aria-label="Context used"
          aria-valuemin="0"
          aria-valuemax="100"
          [attr.aria-valuenow]="usagePercent()"
          [title]="usageTitle()"
        >
          <div class="usage-bar">
            <div class="usage-fill" [style.width.%]="usagePercent()"></div>
          </div>
        </div>
      }
      @if (costLabel()) {
        <span class="cost-label mono" [title]="costTitle()">{{ costLabel() }}</span>
      }
      <span class="pill" [class]="pillClass()" [title]="pillTitle()" aria-live="polite">
        @switch (pillClass()) {
          @case ('run') {
            <span class="spinner"></span>
          }
          @case ('action') {
            <app-icon name="warning" [size]="12" />
          }
          @case ('disc') {
            <app-icon name="plug" [size]="12" />
          }
          @default {
            <app-icon name="check" [size]="12" />
          }
        }
        <span class="pill-label">{{ pillLabel() }}</span>
      </span>
      <button type="button" class="icon-btn" aria-label="Session actions" (click)="menu($event)">
        <app-icon name="more" [size]="16" />
      </button>
      <a
        class="icon-btn"
        [routerLink]="newSessionLink()"
        aria-label="New session in this project"
        title="New session in this project"
      >
        <app-icon name="plus" [size]="16" />
      </a>
      @if (transcriptControls(); as controls) {
        <div class="header-tools"><ng-container [ngTemplateOutlet]="controls" /></div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      flex: none;
      border-bottom: 1px solid var(--border);
      background: var(--bg);
    }
    .head {
      display: flex;
      align-items: center;
      gap: var(--pad-md);
      padding: 6px var(--pad-lg) 6px var(--head-inset, var(--pad-xl));
      min-height: 48px;
    }
    .crumbs {
      color: var(--text-faint);
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      font-size: 13px;
    }
    .chip.sub {
      flex: none;
      font-size: 10.5px;
      font-weight: 650;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--text-faint);
      background: var(--bg-inset);
      border-radius: 999px;
      padding: 2px 8px;
    }
    .crumb {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .crumb-sep {
      flex: none;
    }
    .crumb.title {
      color: var(--text);
    }
    .title-btn {
      /* The title crumb is itself the rename affordance while the agent
         supports it: the thing to change is the thing clicked, and no second
         control competes with the crumb text. Its accessible name is the title
         it shows — it reads as the crumb it is — and the overflow menu carries
         the fixed "Rename session" label for lookups. */
      border-radius: var(--radius-sm);
      /* The hover wash extends past the glyphs without shifting the crumbs. */
      padding-inline: 2px;
      margin-inline: -2px;
    }
    .title-btn:hover {
      background: var(--bg-hover);
    }
    input.title-edit {
      flex: 0 1 auto;
      min-width: 0;
      width: 14em;
      font-family: inherit;
      font-size: 13px;
      color: var(--text);
      background: var(--bg-inset);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 6px;
    }
    input.title-edit:focus {
      outline: none;
      border-color: var(--accent);
    }
    input.title-edit:disabled {
      opacity: 0.6;
    }
    .inline-error {
      flex: none;
      max-width: 32%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border-radius: 999px;
      padding: 3px 10px;
      font-size: 12px;
      font-weight: 550;
      flex: none;
    }
    .pill.idle {
      background: var(--bg-inset);
      color: var(--text-muted);
    }
    /* Running is carried by the pill's spinner, not by colour. */
    .pill.run {
      background: var(--bg-inset);
      color: var(--text-muted);
    }
    .pill.action {
      background: var(--amber-soft);
      color: var(--amber);
    }
    .pill.disc {
      background: var(--warn-soft);
      color: var(--warn);
    }
    .usage {
      flex: none;
    }
    .usage-bar {
      width: 60px;
      height: 4px;
      border-radius: 2px;
      background: var(--bg-sunk);
      overflow: hidden;
    }
    /* On a phone the head is one row: the shell bar above carries the
       navigation, so this row is the session — title, state, meter, and the
       tools that fit. Prompt-to-prompt jumps and the cost label stay off it
       (keyboard affordances and tooltip material), and the state's icon and
       colour carry its label visually; an inline error wraps beneath. */
    @media (width <= 600px) {
      .head {
        column-gap: 6px;
        row-gap: 0;
        flex-wrap: wrap;
        padding: 0 var(--pad-sm) 4px;
      }
      .crumbs {
        flex: 1 1 0;
        font-size: 14px;
      }
      .crumb:not(.title),
      .crumb-sep {
        display: none;
      }
      .head .icon-btn {
        width: 40px;
        height: 40px;
      }
      .title-btn {
        min-height: 40px;
      }
      input.title-edit {
        flex: 1 1 auto;
        width: auto;
        font-size: 16px;
      }
      /* The meter and its cost are tooltip material, which a touch screen
         does not show; the state's icon and colour carry the pill. */
      .chip.sub,
      .usage,
      .cost-label {
        display: none;
      }
      .pill,
      .header-tools {
        flex: none;
      }
      .pill-label {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .inline-error {
        order: 2;
        flex-basis: 100%;
        max-width: 100%;
        white-space: normal;
        overflow-wrap: anywhere;
      }
    }
    .usage-fill {
      height: 100%;
      background: var(--border-strong);
    }
    .cost-label {
      flex: none;
      font-size: 10.5px;
      color: var(--text-faint);
    }
  `,
})
export class SessionHeader {
  readonly transcriptControls = input<TemplateRef<unknown>>();
  private readonly sessionStore = inject(SessionStore);
  private readonly connections = inject(ConnectionService);
  private readonly drafts = inject(DraftStore);
  private readonly menuService = inject(MenuService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);

  readonly open = this.sessionStore.current;
  readonly renaming = this.sessionStore.renaming;
  readonly renameError = this.sessionStore.renameError;
  readonly forkError = this.sessionStore.forkError;

  /** The subagent association when the open session is somebody's child. */
  protected readonly childOf = computed(() => {
    const open = this.open();
    return open ? open.connection.subagents.associations().get(open.sessionId) : undefined;
  });

  readonly stopping = computed(() => {
    const child = this.childOf();
    if (child?.state?.state === 'idle') return false;
    return this.sessionStore.stopping();
  });

  /** Inline title editing, offered only when the agent supports it. */
  readonly editing = signal(false);
  /** The title as it was when editing started; the input itself is uncontrolled. */
  readonly draft = signal('');

  readonly canRename = computed(() => {
    const open = this.open();
    if (!open) return false;
    // The parent names its children.
    if (open.connection.subagents.associations().has(open.sessionId)) return false;
    return open.connection.capabilities()?.session.title === true;
  });

  private readonly titleInput = viewChild<ElementRef<HTMLInputElement>>('titleInput');

  /** Seed and focus the editor when it renders. */
  private readonly focusEditor = effect(() => {
    if (!this.editing()) return;
    const el = this.titleInput()?.nativeElement;
    if (!el) return;
    el.value = this.draft();
    el.focus();
    el.select();
  });

  /** Ticks once a minute so the report age in the usage tooltip stays current. */
  private readonly now = signal(Date.now());

  constructor() {
    setInterval(() => this.now.set(Date.now()), 60_000);
  }

  startEdit(): void {
    if (!this.canRename() || this.renaming()) return;
    this.draft.set(this.title() ?? '');
    this.editing.set(true);
  }

  cancelEdit(): void {
    if (this.renaming()) return;
    this.editing.set(false);
  }

  /** Enter and blur land here; Escape goes to `cancelEdit`. Empty or unchanged edits are not sent. */
  async commit(): Promise<void> {
    if (!this.editing() || this.renaming()) return;
    const next = (this.titleInput()?.nativeElement.value ?? '').trim();
    if (!next || next === (this.title() ?? '')) {
      this.editing.set(false);
      return;
    }
    await this.sessionStore.rename(next);
    this.editing.set(false);
  }

  readonly title = computed(() => {
    const open = this.open();
    if (!open) return null;
    const { title } = open.model.state().info;
    // An explicit null clears the title; only an omitted title falls back to the list.
    if (title !== undefined) return title;
    const summary = open.connection
      .sessions()
      .find((session) => session.sessionId === open.sessionId);
    return summary?.title ?? null;
  });

  readonly folder = computed(() => {
    const cwd = this.open()?.cwd ?? '';
    const parts = cwd.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? cwd;
  });

  /**
   * The "+" link's route: the open session's own connection and `cwd` on the
   * one route that creates a session, so the next session starts in this
   * project. `open()` is null only where the header does not render; the
   * fallback keeps the link well-formed regardless.
   */
  readonly newSessionLink = computed(() => {
    const open = this.open();
    return open ? ['/c', open.connection.id, 'd', open.cwd, 'new'] : ['/'];
  });

  /** Context usage, shown once the agent has reported a size. */
  readonly usage = computed(
    () => this.open()?.model.state().usage ?? { used: 0, size: 0, cost: null },
  );

  readonly usagePercent = computed(() => {
    const usage = this.usage();
    if (usage.size <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round((usage.used / usage.size) * 100)));
  });

  readonly usageTitle = computed(() => {
    const usage = this.usage();
    const parts = [
      `${usage.used.toLocaleString()} / ${usage.size.toLocaleString()} tokens (${this.usagePercent()}%)`,
    ];
    if (usage.cost) parts.push(formatCost(usage.cost));
    // The age matters only for a cached report: one just delivered reads
    // "now" and the suffix reads as reassurance rather than a warning.
    const age = relativeTime(usage.at ?? null, this.now());
    if (age && age !== 'now') parts.push(`reported ${age} ago`);
    return parts.join(' · ');
  });

  /** The session cost as the agent reports it (any currency), once it does. */
  readonly costLabel = computed(() => formatCost(this.usage().cost));

  costTitle(): string {
    return this.costLabel() ? `Session cost so far: ${this.costLabel()}` : '';
  }

  readonly pillClass = computed(() => {
    const open = this.open();
    if (!open) return 'idle';
    if (open.model.phase() === 'disconnected') return 'disc';
    if (this.stopping()) return 'run';
    const child = this.childOf();
    if (child) {
      const s = child.state?.state;
      if (s === 'running') return 'run';
      if (s === 'requires_action') return 'action';
      return 'idle'; // idle, unknown or unconfirmed
    }
    const activity = open.model.state().activity;
    if (activity === 'running') return 'run';
    if (activity === 'requires_action' || open.model.pending().length > 0) return 'action';
    return 'idle';
  });

  readonly pillLabel = computed(() => {
    const open = this.open();
    if (!open) return '';
    if (open.model.phase() === 'disconnected') return 'Activity unknown';
    if (this.stopping()) return 'Stopping…';
    const child = this.childOf();
    if (child) {
      // A child reports through its association: no report means
      // unconfirmed, never idle.
      const snapshot = child.state;
      if (!snapshot) return 'Activity unknown';
      if (snapshot.state === 'running') return 'Running';
      if (snapshot.state === 'requires_action') return 'Needs input';
      if (snapshot.state === 'unknown') return 'Activity unknown';
      const reason = snapshot.stopReason ?? null;
      return reason ? stopReasonLabel(reason) : 'Idle';
    }
    switch (open.model.state().activity) {
      case 'running':
        return 'Running';
      case 'requires_action':
        return 'Needs input';
      case 'unknown':
        return 'Activity unknown';
      default: {
        if (open.model.pending().length > 0) return 'Needs input';
        const reason = open.model.state().stopReason;
        return reason ? stopReasonLabel(reason) : 'Idle';
      }
    }
  });

  pillTitle(): string {
    return this.pillLabel();
  }

  menu(event: Event): void {
    const open = this.open();
    if (!open) return;
    const caps = open.connection.capabilities();
    const child = this.childOf();
    const items: import('../../../ui/menu').MenuItem[] = [
      {
        label: 'Copy session id',
        icon: 'copy',
        action: () => void navigator.clipboard?.writeText(open.sessionId),
      },
      {
        label: 'Copy cwd',
        icon: 'copy',
        action: () => void navigator.clipboard?.writeText(open.cwd),
      },
      {
        label: 'Cancel current turn',
        icon: 'stop',
        // Always offered: a session that looks idle here may still be working.
        disabled: !!child && !child.cancel,
        hint: child && !child.cancel ? 'not supported' : undefined,
        action: () => this.sessionStore.cancel(),
      },
      {
        label: 'Fork session',
        icon: 'fork',
        disabled: !caps?.session.fork || !!child || this.sessionStore.forking(),
        hint:
          caps?.session.fork && !child ? undefined : child ? 'a subagent session' : 'not supported',
        action: () =>
          void this.sessionStore.fork().then((id) => {
            if (id) void this.router.navigate(['/c', open.connection.id, 'd', open.cwd, 's', id]);
          }),
      },
      {
        label: 'Open in new tab',
        icon: 'external',
        // The route's own URL, built the way `routerLink` builds `href`
        // (`Location.prepareExternalUrl`), with the deployment's location strategy.
        action: () => {
          const tree = this.router.createUrlTree([
            '/c',
            open.connection.id,
            'd',
            open.cwd,
            's',
            open.sessionId,
          ]);
          window.open(this.location.prepareExternalUrl(this.router.serializeUrl(tree)), '_blank');
        },
      },
    ];
    if (child) {
      // The parent owns the child: offer the way back. The parent's own `cwd`
      // when the local list does not carry it is the best guess — a child
      // normally runs in its parent's directory.
      const parentCwd =
        open.connection.sessions().find((s) => s.sessionId === child.parentSessionId)?.cwd ??
        open.cwd;
      const route = ['/c', open.connection.id, 'd', parentCwd, 's', child.parentSessionId];
      items.push({
        label: 'Open parent session',
        icon: 'external',
        action: () => void this.router.navigate(route),
      });
    }
    items.push(
      { separator: true },
      {
        label: 'Rename session',
        icon: 'edit',
        disabled: !caps?.session.title || !!child,
        hint: caps?.session.title && !child ? undefined : 'not supported',
        action: () => this.startEdit(),
      },
      {
        label: 'Delete session',
        icon: 'trash',
        danger: true,
        disabled: !caps?.session.delete || !!child,
        hint:
          caps?.session.delete && !child
            ? undefined
            : child
              ? 'a subagent session'
              : 'not supported',
        action: () => {
          const question = this.drafts.hasDraft(open.connection.id, open.sessionId)
            ? 'Delete this session on the agent? Its unsent draft goes with it.'
            : 'Delete this session on the agent?';
          if (!confirm(question)) return;
          const api = open.connection.sessionApi();
          if (!api) return;
          void api.remove(open.sessionId).then(() => {
            open.connection.removeLocalSession(open.sessionId);
            this.sessionStore.deletedOnAgent(open.connection.id, open.sessionId);
            // This view is the deleted session's own: the project it ran in
            // replaces a URL that addresses a session the agent no longer
            // has.
            void this.router.navigate(['/c', open.connection.id, 'd', open.cwd]);
            void this.connections.get(open.connection.id)?.refresh();
          });
        },
      },
    );
    this.menuService.open(event.target as HTMLElement, items);
  }
}
