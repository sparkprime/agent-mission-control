/**
 * Renders a connection's projects and sessions in the folder tree: the one
 * rail layout, so every project sits where it lives on the host. The rows
 * follow one rule: a chevron expands what is beneath its row, a name
 * navigates to that node's browse page, and the rest of the row is a
 * pointer-only toggle. The row of the node the route addresses — a
 * directory being browsed or a session's directory — carries the highlight.
 */
import { Location, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { filter } from 'rxjs';
import { ConnectionService } from '../../core/state/connection.service';
import type { ConnectionRuntime } from '../../core/state/connection-runtime';
import { DraftStore } from '../../core/state/drafts';
import { SessionStore } from '../../core/state/session.store';
import { MenuService } from '../../ui/menu';
import { Icon } from '../../ui/icon';
import { fullTime, relativeTime } from '../../ui/format';
import { normalizeCwd, type Project } from '../../core/state/project-index';
import {
  type FolderRow,
  projectDirectories,
  projectFolders,
  visibleFolderRows,
} from '../../core/state/project-folders';

/** One row of `Project.roots`: a root session and its nested subagent children. */
type RailRow = Project['roots'][number];

/**
 * How many root rows an expanded project previews. The full view is one
 * click away (`RailProject.showAll`), so the tree stays scannable beside a
 * project with hundreds of sessions; why the full view is transient is in
 * `docs/decisions/rail-project-preview.md`.
 */
const PREVIEW_ROOTS = 10;

/** The row shows this session, or a nested subagent child of it. */
function rowHas(row: RailRow, sessionId: string): boolean {
  return (
    row.session.sessionId === sessionId ||
    row.children.some((child) => child.sessionId === sessionId)
  );
}

/**
 * `RailProject` is one project node with its session rows; `Rail` is the
 * whole tree, one section per connection, plus the footer.
 */
@Component({
  selector: 'app-rail-project',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- The whole-row click is a pointer-only convenience, as on a connection
         row: the chevron button and the label link are the named paths. -->
    <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
    <div class="proj-row" [class.active]="active()" (click)="toggle($event)">
      <button
        type="button"
        class="icon-btn chevron"
        (click)="toggle($event)"
        [attr.aria-label]="expanded() ? 'Collapse project' : 'Expand project'"
        [attr.aria-expanded]="expanded()"
      >
        <app-icon [name]="expanded() ? 'chevronDown' : 'chevronRight'" [size]="12" />
      </button>
      <app-icon class="proj-icon" name="folder" [size]="14" />
      <a
        class="proj-label ellipsis grow"
        [title]="project().cwd"
        [routerLink]="projectLink()"
        (click)="$event.stopPropagation()"
        >{{ label() }}</a
      >
      <button
        type="button"
        class="icon-btn row-action"
        (click)="menuFor($event)"
        aria-label="Project actions"
      >
        <app-icon name="more" [size]="14" />
      </button>
      <a
        class="icon-btn new-session"
        [routerLink]="newSessionLink()"
        (click)="$event.stopPropagation()"
        aria-label="New session in this project"
        title="New session in this project"
      >
        <app-icon name="plus" [size]="12" />
      </a>
    </div>
    <ng-content />
    @if (expanded()) {
      <div class="sessions" role="group">
        @for (root of visibleRoots(); track root.session.sessionId) {
          <div class="session-item" role="none">
            @if (root.children.length > 0) {
              <button
                type="button"
                class="icon-btn children-toggle"
                (click)="toggleChildren(root, $event)"
                [attr.aria-label]="
                  childrenExpanded(root) ? 'Collapse subagents' : 'Expand subagents'
                "
                [title]="
                  root.children.length === 1 ? '1 subagent' : root.children.length + ' subagents'
                "
              >
                <app-icon
                  [name]="childrenExpanded(root) ? 'chevronDown' : 'chevronRight'"
                  [size]="12"
                />
              </button>
            }
            <a
              class="session-row"
              role="treeitem"
              [class.active]="activeSessionId() === root.session.sessionId"
              [attr.aria-selected]="activeSessionId() === root.session.sessionId"
              [attr.aria-current]="activeSessionId() === root.session.sessionId ? 'page' : null"
              [attr.aria-expanded]="root.children.length > 0 ? childrenExpanded(root) : null"
              [routerLink]="sessionLink(root.session)"
              [title]="sessionTitle(root.session)"
            >
              @if (rootRunning(root)) {
                <span class="spinner" aria-label="Running"></span>
              }
              @if (rootNeedsInput(root)) {
                <span class="dot warn attention" aria-label="Needs input"></span>
              }
              <span class="session-title ellipsis grow">{{
                root.session.title || 'Untitled'
              }}</span>
              <span class="session-time">{{
                root.session.updatedAt ? relativeTime(root.session.updatedAt, now()) : ''
              }}</span>
            </a>
            <button
              type="button"
              class="icon-btn row-action session-action"
              (click)="sessionMenu(root.session, $event)"
              [attr.aria-label]="'Actions for ' + (root.session.title || 'Untitled')"
            >
              <app-icon name="moreVertical" [size]="14" />
            </button>
          </div>
          @if (root.children.length > 0 && childrenExpanded(root)) {
            <div
              class="child-rows"
              role="group"
              [attr.aria-label]="'Subagents of ' + (root.session.title || 'Untitled')"
            >
              @for (child of root.children; track child.sessionId) {
                <div class="session-item" role="none">
                  <a
                    class="session-row child"
                    role="treeitem"
                    [class.active]="activeSessionId() === child.sessionId"
                    [attr.aria-selected]="activeSessionId() === child.sessionId"
                    [attr.aria-current]="activeSessionId() === child.sessionId ? 'page' : null"
                    [routerLink]="sessionLink(child)"
                    [title]="childTitle(child)"
                  >
                    <app-icon name="bot" [size]="11" />
                    @if (childRunning(child.sessionId)) {
                      <span class="spinner" aria-label="Running"></span>
                    }
                    @if (childNeedsInput(child.sessionId)) {
                      <span class="dot warn attention" aria-label="Needs input"></span>
                    }
                    <span class="session-title ellipsis grow">{{ child.title || 'Subagent' }}</span>
                    <span class="session-time">{{
                      child.updatedAt ? relativeTime(child.updatedAt, now()) : ''
                    }}</span>
                  </a>
                  <button
                    type="button"
                    class="icon-btn row-action session-action"
                    (click)="sessionMenu(child, $event)"
                    [attr.aria-label]="'Actions for ' + (child.title || 'Subagent')"
                  >
                    <app-icon name="moreVertical" [size]="14" />
                  </button>
                </div>
              }
            </div>
          }
        }
        @if (previewsMore()) {
          <button type="button" class="show-older" (click)="showAll()">
            {{ showAllLabel() }}
          </button>
        }
        @if (fullyShown() && runtime().hasMoreForProject(project().cwd)) {
          <button
            type="button"
            class="show-older"
            aria-label="Show older"
            title="Show older sessions"
            [disabled]="runtime().listing()"
            (click)="runtime().loadMoreForProject(project().cwd)"
          >
            @if (runtime().listing()) {
              <span class="spinner"></span>
            }
            More
          </button>
        }
      </div>
    }
  `,
  styles: `
    .proj-row {
      display: flex;
      align-items: center;
      gap: 2px;
      padding: 1px var(--pad-sm);
      margin: 1px 8px 1px calc(10px + var(--folder-indent, 0px));
      border-radius: var(--radius-sm);
      min-height: var(--row-height);
      cursor: pointer;
      user-select: none;
    }
    .proj-row.active {
      background: var(--bg-inset);
    }
    .chevron {
      width: 18px;
      height: 18px;
    }
    .proj-icon {
      flex: none;
      margin-right: 2px;
      color: var(--text-muted);
    }
    .proj-label {
      color: var(--text);
      text-decoration: none;
      padding: 2px 0;
      font-size: 12px;
      font-weight: 400;
    }
    .sessions {
      display: flex;
      flex-direction: column;
      margin: 0 8px 4px calc(34px + var(--folder-indent, 0px));
    }
    .session-item {
      position: relative;
    }
    /* The menu button pins to the row's right edge, always visible; the row's
     * padding keeps the age clear of it. */
    .session-action {
      position: absolute;
      top: 50%;
      right: 2px;
      transform: translateY(-50%);
      width: 22px;
      height: 22px;
    }
    /* The subagent chevron hangs in the row's left gutter, beside the row
     * rather than inside it, so every session title aligns on one column
     * whether or not it has children. */
    .children-toggle {
      position: absolute;
      top: 50%;
      left: -20px;
      transform: translateY(-50%);
      width: 18px;
      height: 18px;
    }
    .session-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 2px 28px 2px 8px;
      min-height: 26px;
      border-radius: var(--radius-sm);
      color: var(--text-muted);
      text-decoration: none;
    }
    .session-row.active {
      background: var(--bg-inset);
      color: var(--text);
    }
    .child-rows {
      display: flex;
      flex-direction: column;
      margin: 0 0 2px 8px;
      padding-left: 6px;
      border-left: 1px solid var(--border);
    }
    .session-row.child {
      min-height: 24px;
      font-size: 11.5px;
      color: var(--text-faint);
    }
    .session-row.child .session-time {
      font-size: 10.5px;
    }
    .session-title {
      font-size: 12px;
    }
    .session-time {
      color: var(--text-faint);
      font-size: 11px;
      font-weight: 400;
      flex: none;
      font-variant-numeric: tabular-nums;
    }
    .attention {
      width: 7px;
      height: 7px;
    }
    .show-older {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      align-self: flex-start;
      padding: 2px 8px;
      border-radius: var(--radius-sm);
      color: var(--text-faint);
      font-size: 11.5px;
    }
    .show-older:hover:not(:disabled) {
      background: var(--bg-hover);
      color: var(--text);
    }
    @media (width <= 900px) {
      .proj-row {
        margin-left: 16px;
      }
      .proj-row .icon-btn,
      .session-action,
      .children-toggle {
        width: 32px;
        height: 36px;
      }
      .sessions {
        margin-left: 52px;
      }
      .children-toggle {
        left: -34px;
      }
      .session-row,
      .session-row.child {
        min-height: 42px;
        padding-right: 38px;
      }
      .child-rows {
        margin-left: 14px;
      }
    }
    @media (width <= 900px) {
      .sessions {
        margin-left: calc(44px + var(--folder-indent, 0px));
      }
    }
  `,
})
class RailProject {
  readonly runtime = input.required<ConnectionRuntime>();
  readonly project = input.required<Project>();
  readonly label = input.required<string>();
  /** The directory the route addresses, for the row highlight. */
  readonly activeCwd = input<string | null>(null);

  private readonly menuService = inject(MenuService);
  private readonly sessionStore = inject(SessionStore);
  private readonly drafts = inject(DraftStore);
  private readonly router = inject(Router);
  private readonly location = inject(Location);

  readonly expanded = computed(() => this.runtime().isProjectExpanded(this.project().cwd));
  /** The row highlight: the route addresses this directory, browsed or as a session's. */
  readonly active = computed(() => this.activeCwd() === this.project().cwd);
  /** The full view, once `showAll` zoomed the preview out to every loaded row. */
  readonly fullyShown = computed(() => this.runtime().isProjectFullyShown(this.project().cwd));
  /**
   * The rows an expanded project shows: every loaded row when fully shown,
   * otherwise the preview — with the row of the session this tab has open
   * (or of the parent a subagent it has open nests under) appended when
   * the preview would cut it, so the reveal on opening a session always
   * lands on a visible row.
   */
  readonly visibleRoots = computed(() => {
    const roots = this.project().roots;
    if (this.fullyShown() || roots.length <= PREVIEW_ROOTS) return roots;
    const preview = roots.slice(0, PREVIEW_ROOTS);
    const active = this.activeSessionId();
    if (active !== null && !preview.some((row) => rowHas(row, active))) {
      const activeRow = roots.find((row) => rowHas(row, active));
      if (activeRow) return [...preview, activeRow];
    }
    return preview;
  });
  /** Whether the preview hides rows — or known older pages — that can be revealed. */
  readonly previewsMore = computed(() => {
    const project = this.project();
    return (
      !this.fullyShown() &&
      (project.roots.length > PREVIEW_ROOTS || this.runtime().hasMoreForProject(project.cwd))
    );
  });
  /**
   * The reveal's label: an exact count only when the project's listing
   * holds every session, because older pages on the agent would make a
   * count a guess.
   */
  readonly showAllLabel = computed(() => {
    const project = this.project();
    return this.runtime().hasMoreForProject(project.cwd)
      ? 'Show all sessions'
      : `Show all ${project.roots.length} sessions`;
  });
  readonly activeSessionId = computed(() => {
    const open = this.sessionStore.current();
    return open && open.connection.id === this.runtime().id ? open.sessionId : null;
  });
  readonly now = signal(Date.now());
  readonly newSessionLink = computed(() => [
    '/c',
    this.runtime().id,
    'd',
    this.project().cwd,
    'new',
  ]);
  readonly projectLink = computed(() => ['/c', this.runtime().id, 'd', this.project().cwd]);

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /**
   * The open session reads its own model; every other row reads the
   * connection's last known activity, so a session that keeps working while
   * no view shows it keeps its spinner.
   */
  running(sessionId: string): boolean {
    const open = this.sessionStore.current();
    if (open && open.connection.id === this.runtime().id && open.sessionId === sessionId) {
      return open.model.state().activity === 'running';
    }
    return this.runtime().activityOf(sessionId)?.state === 'running';
  }

  /**
   * A parent session's subagent children are collapsed until this tab
   * expands them, so the rail stays compact where an agent delegates a lot.
   */
  childrenExpanded(root: RailRow): boolean {
    return this.runtime().isSubagentGroupExpanded(root.session.sessionId);
  }

  toggleChildren(root: RailRow, event: Event): void {
    event.stopPropagation();
    this.runtime().setSubagentGroupExpanded(root.session.sessionId, !this.childrenExpanded(root));
  }

  /**
   * The parent row's spinner: its own, or any hidden child's while the group
   * is collapsed — the fold is the only place a collapsed child's activity
   * is visible. Expanded, each row carries its own.
   */
  rootRunning(root: RailRow): boolean {
    if (this.running(root.session.sessionId)) return true;
    return (
      !this.childrenExpanded(root) &&
      root.children.some((child) => this.childRunning(child.sessionId))
    );
  }

  /** The parent row's input dot, folded the same way as its spinner. */
  rootNeedsInput(root: RailRow): boolean {
    if (this.needsInput(root.session.sessionId)) return true;
    return (
      !this.childrenExpanded(root) &&
      root.children.some((child) => this.childNeedsInput(child.sessionId))
    );
  }

  /**
   * The open session reads its pending requests; every other row reads the
   * requests its connection holds for it plus a reported `requires_action`.
   */
  needsInput(sessionId: string): boolean {
    const open = this.sessionStore.current();
    if (open && open.connection.id === this.runtime().id && open.sessionId === sessionId) {
      return open.model.pending().length > 0;
    }
    return (
      this.runtime().hasHeldRequests(sessionId) ||
      this.runtime().activityOf(sessionId)?.state === 'requires_action'
    );
  }

  /** The association's reported state wins; the open session's own state is the fallback. */
  childRunning(sessionId: string): boolean {
    const assocState = this.runtime().subagents.associationOf(sessionId)?.state?.state;
    if (assocState) return assocState === 'running';
    const open = this.sessionStore.current();
    return !!open && open.sessionId === sessionId && open.model.state().activity === 'running';
  }

  childNeedsInput(sessionId: string): boolean {
    const assocState = this.runtime().subagents.associationOf(sessionId)?.state?.state;
    if (assocState) return assocState === 'requires_action';
    const open = this.sessionStore.current();
    return !!open && open.sessionId === sessionId && open.model.pending().length > 0;
  }

  childTitle(child: { sessionId: string; title?: string | null }): string {
    const assoc = this.runtime().subagents.associationOf(child.sessionId);
    const title = child.title || assoc?.title || `Subagent (${child.sessionId.slice(0, 8)})`;
    const parent = assoc?.parentSessionId;
    const state = assoc?.state?.state;
    const hints: string[] = [];
    if (parent) hints.push(`parent ${parent}`);
    if (state) hints.push(state);
    return hints.length > 0 ? `${title}\n${hints.join(' · ')}` : title;
  }

  /**
   * The row's link: the session's full address, the `cwd` it runs in included.
   * Each row carries its own — a subagent child may run in another directory
   * than the project it is nested under. A child the announcement gave no
   * `cwd` inherits its parent's, which is the project it nests under (ACP
   * says an unset child `cwd` means the parent's).
   */
  sessionLink(session: { sessionId: string; cwd: string }): unknown[] {
    return [
      '/c',
      this.runtime().id,
      'd',
      session.cwd || this.project().cwd,
      's',
      session.sessionId,
    ];
  }

  /**
   * The row's own link for `window.open`, built the way
   * `routerLink` builds the row's `href`: `Location.prepareExternalUrl` applies
   * the deployment's location strategy to the serialised route.
   */
  sessionHref(session: { sessionId: string; cwd: string }): string {
    return this.location.prepareExternalUrl(
      this.router.serializeUrl(this.router.createUrlTree(this.sessionLink(session))),
    );
  }

  /**
   * The row's project as a browse route: where the view goes when the row it
   * names is deleted while being viewed.
   */
  projectBrowseLink(session: { sessionId: string; cwd: string }): unknown[] {
    return ['/c', this.runtime().id, 'd', session.cwd || this.project().cwd];
  }

  protected readonly relativeTime = relativeTime;

  sessionMenu(session: { sessionId: string; cwd: string }, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    const runtime = this.runtime();
    const canDelete = runtime.capabilities()?.session.delete === true;
    // A subagent child belongs to its parent's tree on the agent; the client
    // does not delete it.
    const isChild = runtime.subagents.associations().has(session.sessionId);
    this.menuService.open(event.target as HTMLElement, [
      {
        label: 'Open in new tab',
        icon: 'external',
        action: () => window.open(this.sessionHref(session), '_blank'),
      },
      {
        label: 'Copy session id',
        icon: 'copy',
        action: () => void navigator.clipboard?.writeText(session.sessionId),
      },
      { separator: true },
      {
        label: 'Delete',
        icon: 'trash',
        danger: true,
        disabled: !canDelete || isChild,
        hint: canDelete && !isChild ? undefined : isChild ? 'a subagent session' : 'not supported',
        action: () => {
          const api = runtime.sessionApi();
          const question = this.drafts.hasDraft(runtime.id, session.sessionId)
            ? 'Delete this session on the agent? Its unsent draft goes with it.'
            : 'Delete this session on the agent?';
          if (!api || !confirm(question)) return;
          void api.remove(session.sessionId).then(() => {
            runtime.removeLocalSession(session.sessionId);
            this.sessionStore.deletedOnAgent(runtime.id, session.sessionId);
            // The view follows only when it is on the deleted session, whose
            // URL now addresses a session the agent no longer has: the
            // project it ran in replaces it. A delete from anywhere else
            // moves no view.
            if (
              this.router.url ===
              this.router.serializeUrl(this.router.createUrlTree(this.sessionLink(session)))
            ) {
              void this.router.navigate(this.projectBrowseLink(session));
            }
          });
        },
      },
    ]);
  }

  sessionTitle(session: {
    title?: string | null;
    sessionId: string;
    updatedAt?: string | null;
  }): string {
    const title = session.title || `Untitled (${session.sessionId.slice(0, 8)})`;
    return session.updatedAt ? `${title}\n${fullTime(session.updatedAt)}` : title;
  }

  /** Zoom the project's rows from the preview to everything loaded. */
  showAll(): void {
    this.runtime().setProjectFullyShown(this.project().cwd, true);
  }

  toggle(event: Event): void {
    event.stopPropagation();
    const runtime = this.runtime();
    const next = !this.expanded();
    runtime.setProjectExpanded(this.project().cwd, next);
    if (next) void runtime.loadProjectSessions(this.project().cwd);
  }

  menuFor(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.menuService.open(event.target as HTMLElement, [
      {
        label: 'Copy path',
        icon: 'copy',
        action: () => void navigator.clipboard?.writeText(this.project().cwd),
      },
    ]);
  }
}

@Component({
  selector: 'app-rail-projects',
  imports: [RouterLink, Icon, NgTemplateOutlet, RailProject],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-container *ngTemplateOutlet="branch; context: { $implicit: rows() }" />
    <ng-template #branch let-rows>
      @for (row of rows; track row.cwd) {
        @if (row.project) {
          <app-rail-project
            [style.--folder-indent]="indent(row.depth)"
            [runtime]="runtime()"
            [project]="row.project"
            [label]="row.label"
            [activeCwd]="activeCwd()"
          >
            @if (row.children.length) {
              <ng-container *ngTemplateOutlet="branch; context: { $implicit: row.children }" />
            }
          </app-rail-project>
        } @else {
          <!-- The whole-row click is a pointer-only convenience, as on a
               connection row: the chevron button and the label link are the
               named paths. -->
          <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
          <div
            class="folder-row"
            [style.--folder-indent]="indent(row.depth)"
            [class.active]="isActiveFolder(row)"
            (click)="toggleFolder(row, $event)"
          >
            <button
              type="button"
              class="icon-btn folder-toggle"
              [attr.aria-expanded]="row.expanded"
              [attr.aria-label]="row.label"
              [title]="row.paths[row.paths.length - 1]"
              (click)="toggleFolder(row, $event)"
            >
              <app-icon [name]="row.expanded ? 'chevronDown' : 'chevronRight'" [size]="12" />
            </button>
            <app-icon name="folder" [size]="14" />
            <a
              class="folder-link ellipsis"
              [title]="row.paths[row.paths.length - 1]"
              [routerLink]="['/c', runtime().id, 'd', row.paths[row.paths.length - 1]]"
              (click)="$event.stopPropagation()"
              >{{ row.label }}</a
            >
          </div>
          @if (row.children.length) {
            <ng-container *ngTemplateOutlet="branch; context: { $implicit: row.children }" />
          }
        }
      }
    </ng-template>
  `,
  styles: `
    :host {
      display: block;
    }
    .folder-row {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 1px var(--pad-sm);
      margin: 1px 8px 1px calc(10px + var(--folder-indent, 0px));
      border-radius: var(--radius-sm);
      min-height: var(--row-height);
      width: calc(100% - 18px - var(--folder-indent, 0px));
      text-align: start;
      font-size: 12px;
      color: var(--text-muted);
      cursor: pointer;
      user-select: none;
    }
    .folder-row:hover {
      background: var(--bg-hover);
      color: var(--text);
    }
    .folder-row.active {
      background: var(--bg-inset);
      color: var(--text);
    }
    .folder-toggle {
      width: 18px;
      height: 18px;
    }
    .folder-row app-icon {
      flex: none;
    }
    .folder-link {
      color: inherit;
      text-decoration: none;
      min-width: 0;
    }
    @media (width <= 900px) {
      .folder-toggle {
        width: 32px;
        height: 36px;
      }
    }
  `,
})
class RailProjects {
  private readonly connections = inject(ConnectionService);

  readonly runtime = input.required<ConnectionRuntime>();
  /** The directory the route addresses, for the row highlight. */
  readonly activeCwd = input<string | null>(null);

  private readonly folders = computed(() => projectFolders(this.runtime().projects()));

  readonly rows = computed(() =>
    visibleFolderRows(this.folders(), (cwd) => this.runtime().isProjectExpanded(cwd)),
  );

  indent(depth: number): string {
    return `${depth * 8}px`;
  }

  /** The row highlight: the route addresses one of the paths this compact row stands for. */
  isActiveFolder(row: FolderRow): boolean {
    const active = this.activeCwd();
    return active !== null && row.paths.some((path) => path === active);
  }

  toggleFolder(row: FolderRow, event: Event): void {
    event.stopPropagation();
    this.connections.setProjectPathExpanded(this.runtime().id, row.paths, !row.expanded);
  }
}

@Component({
  selector: 'app-rail',
  imports: [RouterLink, Icon, RailProjects],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="rail" role="tree" aria-label="Sessions">
      <div class="rail-scroll">
        @for (runtime of runtimes(); track runtime.id) {
          <section class="conn" [attr.aria-expanded]="runtime.expanded()">
            <!-- The whole-row click is a pointer-only convenience: the chevron button
                 beside it is the keyboard path to the same toggle. -->
            <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
            <div
              class="conn-row"
              role="treeitem"
              [class.active-conn]="isActiveConnection(runtime.id)"
              [attr.aria-selected]="isActiveConnection(runtime.id)"
              [class.disabled]="runtime.status() === 'disabled'"
              (click)="toggleConnection(runtime, $event)"
              [title]="connLabel(runtime)"
            >
              <button
                type="button"
                class="icon-btn chevron"
                [class.danger]="runtime.status() === 'error'"
                [class.warn]="runtime.status() === 'auth-required'"
                (click)="toggleConnection(runtime, $event)"
                [attr.aria-label]="connLabel(runtime)"
                [title]="connLabel(runtime)"
              >
                @if (connIcon(runtime); as icon) {
                  <app-icon [name]="icon" [size]="connIconSize(runtime)" />
                } @else {
                  <span class="spinner" aria-hidden="true"></span>
                }
              </button>
              <a
                class="conn-name ellipsis grow"
                [routerLink]="['/c', runtime.id]"
                (click)="$event.stopPropagation()"
                title="Show this connection's sessions"
                >{{ runtime.config.name }}</a
              >
              <span class="agent-name ellipsis">{{ agentLabel(runtime) }}</span>
              <button
                type="button"
                class="icon-btn row-action"
                (click)="connectionMenu(runtime, $event)"
                aria-label="Connection actions"
              >
                <app-icon name="more" [size]="14" />
              </button>
            </div>

            @if (runtime.expanded()) {
              @switch (runtime.status()) {
                @case ('error') {
                  <div class="conn-error">
                    <app-icon name="error" [size]="13" />
                    <span class="ellipsis grow" [title]="runtime.errorText() ?? ''">{{
                      runtime.errorText() ?? 'Connection failed'
                    }}</span>
                    @if (runtime.certificateTrustLink(); as link) {
                      <a class="btn small" [href]="link" target="_blank" rel="noopener noreferrer">
                        Open the server's page
                      </a>
                    }
                    <button type="button" class="btn small" (click)="runtime.reconnect()">
                      Reconnect
                    </button>
                  </div>
                }
                @case ('auth-required') {
                  <div class="conn-error warn">
                    <app-icon name="key" [size]="13" />
                    <span class="ellipsis grow">Authentication required — see Settings</span>
                    <a class="btn small" routerLink="/settings">Open</a>
                  </div>
                }
                @case ('disabled') {
                  <div class="conn-status">
                    <app-icon name="zap" [size]="13" />
                    <span class="ellipsis grow">Connection disabled</span>
                    <button type="button" class="btn small" (click)="runtime.setEnabled(true)">
                      Enable
                    </button>
                  </div>
                }
                @default {
                  <div class="row-add">
                    <button type="button" class="add-btn" (click)="newSessionIn(runtime)">
                      <app-icon name="plus" [size]="11" /> New session in…
                    </button>
                  </div>
                  @if (runtime.listing() && runtime.projects().length === 0) {
                    <div class="conn-status"><span class="spinner"></span> Loading sessions…</div>
                  }
                  <app-rail-projects [runtime]="runtime" [activeCwd]="routeCwd()" />
                }
              }
            }
          </section>
        }
      </div>
    </div>
  `,
  styles: `
    /*
     * The rail is a flex item of the shell's rail pane, whose width is the
     * user's resize. A flex item's automatic minimum size is its content's
     * min-content width — the longest no-wrap session title — so without
     * min-width: 0 the rail grows past the pane and its rows spill over the
     * pane's background and border. With it, rows are laid out inside the
     * pane and the .ellipsis titles truncate.
     */
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      min-width: 0;
      flex: 1 1 auto;
    }
    .rail {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      width: 100%;
    }
    /*
     * The gutter is reserved even when nothing overflows, so collapsing a
     * project doesn't shift the right-aligned row actions and agent names
     * sideways as the scrollbar appears and disappears.
     */
    .rail-scroll {
      flex: 1 1 auto;
      overflow-y: auto;
      scrollbar-gutter: stable;
      padding: var(--pad-sm) 0 var(--pad-lg);
    }
    @media (width <= 900px) {
      .rail-scroll {
        --row-height: 42px;
        overscroll-behavior: contain;
      }
      .conn-row .icon-btn {
        width: 32px;
        height: 36px;
      }
    }
    .conn {
      margin-bottom: var(--pad-md);
    }
    .conn + .conn {
      border-top: 1px solid var(--border);
      padding-top: var(--pad-md);
    }
    .conn-row {
      display: flex;
      align-items: center;
      gap: 2px;
      padding: 2px var(--pad-sm);
      margin: 0 8px;
      border-radius: var(--radius-sm);
      min-height: var(--row-height);
      cursor: pointer;
      user-select: none;
    }
    .conn-row.active-conn {
      background: var(--bg-inset);
    }
    .conn-row.disabled {
      color: var(--text-faint);
    }
    .conn-row.disabled .chevron {
      color: var(--text-faint);
    }
    .chevron.danger {
      color: var(--danger);
    }
    .chevron.warn {
      color: var(--amber);
    }
    .conn-name {
      font-weight: 400;
      font-size: 12px;
      color: var(--text);
      text-decoration: none;
    }
    .agent-name {
      color: var(--text-faint);
      font-size: 11.5px;
      flex: none;
      max-width: 40%;
    }
    .chevron {
      width: 18px;
      height: 18px;
    }
    .conn-error {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 2px 12px;
      padding: 6px 10px;
      border-radius: var(--radius-sm);
      background: var(--danger-soft);
      color: var(--danger);
      font-size: 12px;
    }
    .conn-error.warn {
      background: var(--amber-soft);
      color: var(--amber);
    }
    .conn-status {
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--text-faint);
      padding: 4px 16px;
      font-size: 12px;
    }
    .row-add {
      padding: 1px 8px 1px 34px;
    }
    .add-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 6px;
      border-radius: var(--radius-sm);
      color: var(--text-faint);
      font-size: 12px;
    }
    .show-older {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin: 2px 8px 0 34px;
      padding: 2px 6px;
      border-radius: var(--radius-sm);
      color: var(--text-faint);
      font-size: 11.5px;
    }
    .show-older:hover:not(:disabled) {
      background: var(--bg-hover);
      color: var(--text);
    }
  `,
})
export class Rail {
  private readonly connections = inject(ConnectionService);
  private readonly sessionStore = inject(SessionStore);
  private readonly menu = inject(MenuService);
  private readonly router = inject(Router);
  private readonly navigated = toSignal(
    this.router.events.pipe(filter((event) => event instanceof NavigationEnd)),
  );

  readonly runtimes = this.connections.runtimes;

  readonly openSession = this.sessionStore.current;

  /**
   * The node the route addresses: the connection of a browse or session
   * route, and its directory. Both come from the route rather than the open
   * session so a browsed node highlights too; a session route names the
   * same directory the session runs in, so the row that owns the open
   * session carries the same highlight.
   */
  private readonly routeConnection = computed(() => {
    this.navigated();
    return this.router.routerState.snapshot.root.firstChild?.paramMap.get('connectionId') ?? null;
  });
  readonly routeCwd = computed(() => {
    this.navigated();
    const cwd = this.router.routerState.snapshot.root.firstChild?.paramMap.get('cwd');
    return cwd ? normalizeCwd(cwd) : null;
  });

  constructor() {
    effect(() => {
      this.navigated();
      const params = this.router.routerState.snapshot.root.firstChild?.paramMap;
      const connectionId = params?.get('connectionId');
      const cwd = params?.get('cwd');
      if (!connectionId || !cwd) return;
      // Reveal ancestors even before the list arrives, without pinning them open.
      // The session and browse views already reveal the project itself.
      const ancestors = projectDirectories(normalizeCwd(cwd)).slice(0, -1);
      untracked(() =>
        this.connections.setProjectPathExpanded(
          connectionId,
          ancestors.map((folder) => folder.cwd),
          true,
        ),
      );
    });
    effect(() => {
      const open = this.openSession();
      if (!open) return;
      // `untracked`: the effect expands the path once, when the session
      // becomes current — it must not keep it expanded. With the expansion
      // reads tracked, every collapse re-ran this effect, which instantly
      // re-expanded the connection and project owning the current session.
      untracked(() => {
        const runtime = this.connections.get(open.connection.id);
        if (runtime && !runtime.expanded()) runtime.setExpanded(true);
        if (runtime && !runtime.isProjectExpanded(open.cwd)) {
          runtime.setProjectExpanded(open.cwd, true);
        }
        // An open subagent child is reached through its parent's row, so
        // the reveal opens that row's collapsed group too — once, like the
        // connection and project above it.
        const parent = runtime?.subagents.associationOf(open.sessionId)?.parentSessionId;
        if (runtime && parent && !runtime.isSubagentGroupExpanded(parent)) {
          runtime.setSubagentGroupExpanded(parent, true);
        }
      });
    });
  }

  toggleConnection(runtime: ConnectionRuntime, event: Event): void {
    event.stopPropagation();
    if (runtime.status() === 'ready' || runtime.status() === 'disabled') {
      runtime.setExpanded(!runtime.expanded());
    } else {
      // Never collapses: a not-connected row stays open so the click retries.
      runtime.setExpanded(true);
    }
  }

  isActiveConnection(connId: string): boolean {
    return this.routeConnection() === connId;
  }

  /** The head glyph of a connection row; null means a spinner. */
  connIcon(runtime: ConnectionRuntime): string | null {
    switch (runtime.status()) {
      case 'ready':
        return runtime.expanded() ? 'chevronDown' : 'chevronRight';
      case 'auth-required':
        return 'key';
      case 'connecting':
      case 'initializing':
      case 'reconnecting':
        return null; // spinner
      default:
        // idle (never opened), error (failed), disabled (turned off)
        return 'plugOff';
    }
  }

  /** Chevrons are single light strokes; the denser glyphs need a pixel more. */
  connIconSize(runtime: ConnectionRuntime): number {
    return runtime.status() === 'ready' ? 12 : 13;
  }

  /** Tooltip and accessible label for the glyph. */
  connLabel(runtime: ConnectionRuntime): string {
    switch (runtime.status()) {
      case 'ready':
        return runtime.expanded() ? 'Connected — collapse' : 'Connected — expand';
      case 'connecting':
      case 'initializing':
        return 'Connecting…';
      case 'reconnecting':
        return `${runtime.errorText() ?? 'Connection lost'} — reconnecting…`;
      case 'auth-required':
        return 'Authentication required — see Settings';
      case 'error':
        return `${runtime.errorText() ?? 'Connection failed'} — click to reconnect`;
      case 'disabled':
        return runtime.expanded()
          ? 'Connection disabled — collapse'
          : 'Connection disabled — expand to enable';
      default:
        return 'Not connected — click to connect';
    }
  }

  agentLabel(runtime: ConnectionRuntime): string {
    const info = runtime.agentInfo();
    if (!info) return '';
    const name = info.title ?? info.name;
    return info.version ? `${name} ${info.version}` : name;
  }

  connectionMenu(runtime: ConnectionRuntime, event: Event): void {
    event.stopPropagation();
    this.menu.open(event.target as HTMLElement, [
      { label: 'Refresh sessions', icon: 'refresh', action: () => void runtime.refresh() },
      { label: 'Reconnect', icon: 'plug', action: () => runtime.reconnect() },
      { separator: true },
      {
        label: runtime.config.enabled ? 'Disable' : 'Enable',
        icon: 'zap',
        action: () => runtime.setEnabled(!runtime.config.enabled),
      },
      {
        label: 'Edit…',
        icon: 'edit',
        action: () => void this.router.navigate(['/settings'], { fragment: runtime.id }),
      },
      { separator: true },
      {
        label: 'Remove',
        icon: 'trash',
        danger: true,
        action: () => {
          if (confirm(`Remove connection "${runtime.config.name}"?`)) {
            this.connections.removeConnection(runtime.id);
          }
        },
      },
    ]);
  }

  newSessionIn(runtime: ConnectionRuntime): void {
    void this.router.navigate(['/settings', 'add-project', runtime.id]);
  }

  protected readonly relativeTime = relativeTime;
  protected readonly fullTime = fullTime;
}
