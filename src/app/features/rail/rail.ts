/**
 * Renders each host's merged folder tree and sessions: the one rail layout,
 * so connections that share a host alias fold their sessions side by side
 * under the same directories. The rows expand or collapse in place; session
 * rows are links carrying their owning connection and original `cwd`.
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
import {
  effectiveHostAlias,
  enabledHostRuntimes,
  type HostGroup,
  type HostProject,
  type HostRailSession,
  type HostSessionEntry,
} from '../../core/state/host-groups';
import { SessionStore } from '../../core/state/session.store';
import { MenuService } from '../../ui/menu';
import { Icon } from '../../ui/icon';
import { fullTime, relativeTime } from '../../ui/format';
import { normalizeCwd } from '../../core/state/project-index';
import {
  type FolderRow,
  projectDirectories,
  projectFolders,
  visibleFolderRows,
} from '../../core/state/project-folders';

/**
 * How many root rows an expanded project previews. The full view is one
 * click away (`RailProject.showAll`), so the tree stays scannable beside a
 * project with hundreds of sessions; why the full view is transient is in
 * `docs/decisions/rail-project-preview.md`.
 */
const PREVIEW_ROOTS = 10;

function sessionKey(connectionId: string, sessionId: string): string {
  return `${connectionId}\u0000${sessionId}`;
}

/** The row shows this session (on the same connection), or a nested subagent child of it. */
function rowHas(row: HostRailSession, activeKey: string): boolean {
  return (
    sessionKey(row.runtime.id, row.session.sessionId) === activeKey ||
    row.children.some(
      (child) => sessionKey(child.runtime.id, child.session.sessionId) === activeKey,
    )
  );
}

function formatAgentInfo(runtime: ConnectionRuntime): string {
  const info = runtime.agentInfo();
  if (!info) return '';
  const name = info.title ?? info.name;
  return info.version ? `${name} ${info.version}` : name;
}

/**
 * `RailProject` is one merged host directory with its session rows; `Rail` is
 * the whole tree, one section per host alias.
 */
@Component({
  selector: 'app-rail-project',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="proj-row" [class.active]="active()">
      <button
        type="button"
        class="project-toggle grow"
        (click)="toggle()"
        [attr.aria-label]="(expanded() ? 'Collapse project: ' : 'Expand project: ') + label()"
        [attr.aria-expanded]="expanded()"
        [title]="project().cwd"
      >
        <span class="chevron" aria-hidden="true">
          <app-icon [name]="expanded() ? 'chevronDown' : 'chevronRight'" [size]="12" />
        </span>
        <app-icon class="proj-icon" name="folder" [size]="14" />
        <span class="proj-label ellipsis">{{ label() }}</span>
      </button>
      <button
        type="button"
        class="icon-btn row-action"
        (click)="menuFor($event)"
        aria-label="Project actions"
      >
        <app-icon name="more" [size]="14" />
      </button>
      @if (eligible().length === 1) {
        <a
          class="icon-btn new-session"
          [routerLink]="newSessionLink(eligible()[0])"
          aria-label="New session in this project"
          title="New session in this project"
        >
          <app-icon name="plus" [size]="12" />
        </a>
      } @else {
        <button
          type="button"
          class="icon-btn new-session"
          [disabled]="eligible().length === 0"
          (click)="openNewSessionMenu($event)"
          aria-label="New session in this project"
          [title]="
            eligible().length === 0
              ? 'No enabled connections on this host'
              : 'New session in this project'
          "
        >
          <app-icon name="plus" [size]="12" />
        </button>
      }
    </div>
    <ng-content />
    @if (expanded()) {
      <div class="sessions" role="group">
        @for (root of visibleRoots(); track rowTrackKey(root)) {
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
              [class.active]="isActiveEntry(root)"
              [attr.aria-selected]="isActiveEntry(root)"
              [attr.aria-current]="isActiveEntry(root) ? 'page' : null"
              [attr.aria-expanded]="root.children.length > 0 ? childrenExpanded(root) : null"
              [routerLink]="sessionLink(root)"
              [title]="sessionTitle(root)"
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
              @if (showConnectionBadge()) {
                <span class="session-conn ellipsis">{{ root.runtime.config.name }}</span>
              }
              <span class="session-time">{{
                root.session.updatedAt ? relativeTime(root.session.updatedAt, now()) : ''
              }}</span>
            </a>
            <button
              type="button"
              class="icon-btn row-action session-action"
              (click)="sessionMenu(root, $event)"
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
              @for (child of root.children; track entryTrackKey(child)) {
                <div class="session-item" role="none">
                  <a
                    class="session-row child"
                    role="treeitem"
                    [class.active]="isActiveEntry(child)"
                    [attr.aria-selected]="isActiveEntry(child)"
                    [attr.aria-current]="isActiveEntry(child) ? 'page' : null"
                    [routerLink]="sessionLink(child)"
                    [title]="childTitle(child)"
                  >
                    <app-icon name="bot" [size]="11" />
                    @if (childRunning(child)) {
                      <span class="spinner" aria-label="Running"></span>
                    }
                    @if (childNeedsInput(child)) {
                      <span class="dot warn attention" aria-label="Needs input"></span>
                    }
                    <span class="session-title ellipsis grow">{{
                      child.session.title || 'Subagent'
                    }}</span>
                    <span class="session-time">{{
                      child.session.updatedAt ? relativeTime(child.session.updatedAt, now()) : ''
                    }}</span>
                  </a>
                  <button
                    type="button"
                    class="icon-btn row-action session-action"
                    (click)="sessionMenu(child, $event)"
                    [attr.aria-label]="'Actions for ' + (child.session.title || 'Subagent')"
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
        @if (fullyShown()) {
          @for (rt of moreRuntimes(); track rt.id) {
            <button
              type="button"
              class="show-older"
              [attr.aria-label]="
                moreRuntimes().length > 1 ? 'Show older (' + rt.config.name + ')' : 'Show older'
              "
              [title]="
                moreRuntimes().length > 1
                  ? 'Show older sessions from ' + rt.config.name
                  : 'Show older sessions'
              "
              [disabled]="rt.listing()"
              (click)="loadMore(rt)"
            >
              @if (rt.listing()) {
                <span class="spinner"></span>
              }
              {{ moreRuntimes().length > 1 ? 'More (' + rt.config.name + ')' : 'More' }}
            </button>
          }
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
      user-select: none;
    }
    .proj-row.active {
      background: var(--bg-inset);
    }
    .project-toggle {
      display: flex;
      align-items: center;
      align-self: stretch;
      gap: 2px;
      text-align: start;
      border-radius: var(--radius-sm);
    }
    .project-toggle:hover {
      background: var(--bg-hover);
    }
    .chevron {
      display: grid;
      place-items: center;
      flex: none;
      width: 18px;
    }
    .project-toggle .chevron {
      color: var(--text-muted);
    }
    .proj-icon {
      flex: none;
      margin-right: 2px;
      color: var(--text-muted);
    }
    .proj-label {
      color: var(--text);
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
    .session-conn {
      flex: none;
      max-width: 76px;
      padding: 0 5px;
      border-radius: 999px;
      background: var(--bg-inset);
      color: var(--text-faint);
      font-size: 10px;
      line-height: 16px;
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
      .project-toggle .chevron,
      .proj-row .icon-btn,
      .session-action,
      .children-toggle {
        width: 32px;
        height: 36px;
      }
      .sessions {
        margin-left: calc(44px + var(--folder-indent, 0px));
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
  `,
})
class RailProject {
  readonly host = input.required<HostGroup>();
  readonly project = input.required<HostProject>();
  readonly label = input.required<string>();
  /** The directory the route addresses (when the route belongs to this host). */
  readonly activeCwd = input<string | null>(null);

  private readonly connections = inject(ConnectionService);
  private readonly menuService = inject(MenuService);
  private readonly sessionStore = inject(SessionStore);
  private readonly drafts = inject(DraftStore);
  private readonly router = inject(Router);
  private readonly location = inject(Location);

  readonly eligible = computed(() => enabledHostRuntimes(this.host().runtimes));
  readonly showConnectionBadge = computed(() => this.host().runtimes.length > 1);
  readonly expanded = computed(() =>
    this.connections.isHostProjectExpanded(this.host().alias, this.project().cwd),
  );
  readonly active = computed(() => this.activeCwd() === this.project().cwd);
  readonly fullyShown = computed(
    () =>
      this.connections.isHostProjectFullyShown(this.host().alias, this.project().cwd) ||
      this.project().roots.length <= PREVIEW_ROOTS,
  );
  readonly activeSessionKey = computed(() => {
    const open = this.sessionStore.current();
    return open ? sessionKey(open.connection.id, open.sessionId) : null;
  });
  readonly visibleRoots = computed(() => {
    const roots = this.project().roots;
    if (this.fullyShown()) return roots;
    const preview = roots.slice(0, PREVIEW_ROOTS);
    const activeKey = this.activeSessionKey();
    if (activeKey !== null && !preview.some((row) => rowHas(row, activeKey))) {
      const activeRow = roots.find((row) => rowHas(row, activeKey));
      if (activeRow) return [...preview, activeRow];
    }
    return preview;
  });
  readonly previewsMore = computed(() => !this.fullyShown());
  readonly moreRuntimes = computed(() => {
    const cwd = this.project().cwd;
    const out: ConnectionRuntime[] = [];
    for (const slice of this.project().projects) {
      const rt = this.connections.get(slice.connectionId);
      if (rt && rt.hasMoreForProject(cwd)) out.push(rt);
    }
    return out;
  });
  readonly showAllLabel = computed(() =>
    this.moreRuntimes().length > 0
      ? 'Show all sessions'
      : `Show all ${this.project().roots.length} sessions`,
  );
  readonly now = signal(Date.now());

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  rowTrackKey(root: HostRailSession): string {
    return sessionKey(root.runtime.id, root.session.sessionId);
  }

  entryTrackKey(entry: HostSessionEntry): string {
    return sessionKey(entry.runtime.id, entry.session.sessionId);
  }

  isActiveEntry(entry: HostSessionEntry): boolean {
    return this.activeSessionKey() === sessionKey(entry.runtime.id, entry.session.sessionId);
  }

  newSessionLink(runtime: ConnectionRuntime): unknown[] {
    return ['/c', runtime.id, 'd', this.project().cwd, 'new'];
  }

  openNewSessionMenu(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    const eligible = this.eligible();
    if (eligible.length === 0) return;
    this.menuService.open(event.currentTarget as HTMLElement, [
      { heading: `New session on ${this.host().alias}` },
      ...eligible.map((runtime) => ({
        label: runtime.config.name,
        hint: formatAgentInfo(runtime) || runtime.status(),
        icon: 'plus',
        action: () => void this.router.navigate(this.newSessionLink(runtime)),
      })),
    ]);
  }

  running(entry: HostSessionEntry): boolean {
    const open = this.sessionStore.current();
    if (
      open &&
      open.connection.id === entry.runtime.id &&
      open.sessionId === entry.session.sessionId
    ) {
      return open.model.state().activity === 'running';
    }
    return entry.runtime.activityOf(entry.session.sessionId)?.state === 'running';
  }

  childrenExpanded(root: HostRailSession): boolean {
    return root.runtime.isSubagentGroupExpanded(root.session.sessionId);
  }

  toggleChildren(root: HostRailSession, event: Event): void {
    event.stopPropagation();
    root.runtime.setSubagentGroupExpanded(root.session.sessionId, !this.childrenExpanded(root));
  }

  rootRunning(root: HostRailSession): boolean {
    if (this.running(root)) return true;
    return !this.childrenExpanded(root) && root.children.some((child) => this.childRunning(child));
  }

  rootNeedsInput(root: HostRailSession): boolean {
    if (this.needsInput(root)) return true;
    return (
      !this.childrenExpanded(root) && root.children.some((child) => this.childNeedsInput(child))
    );
  }

  needsInput(entry: HostSessionEntry): boolean {
    const open = this.sessionStore.current();
    if (
      open &&
      open.connection.id === entry.runtime.id &&
      open.sessionId === entry.session.sessionId
    ) {
      return open.model.pending().length > 0;
    }
    return (
      entry.runtime.hasHeldRequests(entry.session.sessionId) ||
      entry.runtime.activityOf(entry.session.sessionId)?.state === 'requires_action'
    );
  }

  childRunning(child: HostSessionEntry): boolean {
    const assocState = child.runtime.subagents.associationOf(child.session.sessionId)?.state?.state;
    if (assocState) return assocState === 'running';
    const open = this.sessionStore.current();
    return (
      !!open &&
      open.connection.id === child.runtime.id &&
      open.sessionId === child.session.sessionId &&
      open.model.state().activity === 'running'
    );
  }

  childNeedsInput(child: HostSessionEntry): boolean {
    const assocState = child.runtime.subagents.associationOf(child.session.sessionId)?.state?.state;
    if (assocState) return assocState === 'requires_action';
    const open = this.sessionStore.current();
    return (
      !!open &&
      open.connection.id === child.runtime.id &&
      open.sessionId === child.session.sessionId &&
      open.model.pending().length > 0
    );
  }

  childTitle(child: HostSessionEntry): string {
    const assoc = child.runtime.subagents.associationOf(child.session.sessionId);
    const title =
      child.session.title || assoc?.title || `Subagent (${child.session.sessionId.slice(0, 8)})`;
    const parent = assoc?.parentSessionId;
    const state = assoc?.state?.state;
    const hints: string[] = [];
    if (this.showConnectionBadge()) hints.push(child.runtime.config.name);
    if (parent) hints.push(`parent ${parent}`);
    if (state) hints.push(state);
    return hints.length > 0 ? `${title}\n${hints.join(' · ')}` : title;
  }

  sessionLink(entry: HostSessionEntry): unknown[] {
    return [
      '/c',
      entry.runtime.id,
      'd',
      entry.session.cwd || this.project().cwd,
      's',
      entry.session.sessionId,
    ];
  }

  sessionHref(entry: HostSessionEntry): string {
    return this.location.prepareExternalUrl(
      this.router.serializeUrl(this.router.createUrlTree(this.sessionLink(entry))),
    );
  }

  protected readonly relativeTime = relativeTime;

  sessionMenu(entry: HostSessionEntry, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    const runtime = entry.runtime;
    const session = entry.session;
    const canDelete = runtime.capabilities()?.session.delete === true;
    const isChild = runtime.subagents.associations().has(session.sessionId);
    this.menuService.open(event.target as HTMLElement, [
      {
        label: 'Open in new tab',
        icon: 'external',
        action: () => window.open(this.sessionHref(entry), '_blank'),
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
            if (
              this.router.url ===
              this.router.serializeUrl(this.router.createUrlTree(this.sessionLink(entry)))
            ) {
              void this.router.navigate(['/']);
            }
          });
        },
      },
    ]);
  }

  sessionTitle(entry: HostSessionEntry): string {
    const title = entry.session.title || `Untitled (${entry.session.sessionId.slice(0, 8)})`;
    const hints: string[] = [];
    if (this.showConnectionBadge()) hints.push(entry.runtime.config.name);
    if (entry.session.updatedAt) hints.push(fullTime(entry.session.updatedAt));
    return hints.length > 0 ? `${title}\n${hints.join(' · ')}` : title;
  }

  showAll(): void {
    this.connections.setHostProjectFullyShown(this.host().alias, this.project().cwd, true);
  }

  loadMore(runtime: ConnectionRuntime): void {
    this.connections.setHostProjectFullyShown(this.host().alias, this.project().cwd, true);
    void runtime.loadMoreForProject(this.project().cwd);
  }

  toggle(): void {
    const next = !this.expanded();
    this.connections.setHostProjectExpanded(this.host().alias, this.project().cwd, next);
    if (next) this.connections.loadHostProjectSessions(this.host().alias, this.project().cwd);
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
  imports: [Icon, NgTemplateOutlet, RailProject],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-container *ngTemplateOutlet="branch; context: { $implicit: rows() }" />
    <ng-template #branch let-rows>
      @for (row of rows; track row.cwd) {
        @if (row.project) {
          <app-rail-project
            [style.--folder-indent]="indent(row.depth)"
            [host]="host()"
            [project]="row.project"
            [label]="row.label"
            [activeCwd]="activeCwd()"
          >
            @if (row.children.length) {
              <ng-container *ngTemplateOutlet="branch; context: { $implicit: row.children }" />
            }
          </app-rail-project>
        } @else {
          <button
            type="button"
            class="folder-row"
            [style.--folder-indent]="indent(row.depth)"
            [class.active]="isActiveFolder(row)"
            [attr.aria-expanded]="row.expanded"
            [title]="row.paths[row.paths.length - 1]"
            (click)="toggleFolder(row)"
          >
            <span class="chevron" aria-hidden="true">
              <app-icon [name]="row.expanded ? 'chevronDown' : 'chevronRight'" [size]="12" />
            </span>
            <app-icon name="folder" [size]="14" />
            <span class="ellipsis">{{ row.label }}</span>
          </button>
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
    .chevron {
      display: grid;
      place-items: center;
      flex: none;
      width: 18px;
    }
    .folder-row app-icon {
      flex: none;
    }
    @media (width <= 900px) {
      .chevron {
        width: 32px;
        height: 36px;
      }
    }
  `,
})
class RailProjects {
  private readonly connections = inject(ConnectionService);

  readonly host = input.required<HostGroup>();
  readonly activeCwd = input<string | null>(null);

  private readonly folders = computed(() => projectFolders(this.host().projects));

  readonly rows = computed(() =>
    visibleFolderRows(this.folders(), (cwd) =>
      this.connections.isHostProjectExpanded(this.host().alias, cwd),
    ),
  );

  indent(depth: number): string {
    return `${depth * 8}px`;
  }

  isActiveFolder(row: FolderRow<HostProject>): boolean {
    const active = this.activeCwd();
    return active !== null && row.paths.some((path) => path === active);
  }

  toggleFolder(row: FolderRow<HostProject>): void {
    this.connections.setHostProjectPathExpanded(this.host().alias, row.paths, !row.expanded);
  }
}

@Component({
  selector: 'app-rail',
  imports: [RouterLink, Icon, RailProjects],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="rail" role="tree" aria-label="Sessions">
      <div class="rail-scroll">
        @for (host of hosts(); track host.alias) {
          <section class="conn" [attr.aria-expanded]="isHostExpanded(host)">
            <div
              class="conn-row"
              role="treeitem"
              [class.active-conn]="isActiveHost(host.alias)"
              [attr.aria-selected]="isActiveHost(host.alias)"
              [class.disabled]="allDisabled(host)"
              [title]="hostTooltip(host)"
            >
              <button
                type="button"
                class="connection-toggle grow"
                (click)="toggleHost(host)"
                [attr.aria-expanded]="isHostExpanded(host)"
                [attr.aria-label]="host.alias + ': ' + hostTooltip(host)"
              >
                <span
                  class="chevron"
                  [class.danger]="hostTone(host) === 'danger'"
                  [class.warn]="hostTone(host) === 'warn'"
                  aria-hidden="true"
                >
                  @if (hostIcon(host); as icon) {
                    <app-icon [name]="icon" [size]="hostIconSize(host)" />
                  } @else {
                    <span class="spinner"></span>
                  }
                </span>
                <span class="conn-name ellipsis grow">{{ host.alias }}</span>
                <span class="agent-name ellipsis">{{ hostMeta(host) }}</span>
              </button>
              <button
                type="button"
                class="icon-btn row-action"
                (click)="hostMenu(host, $event)"
                [attr.aria-label]="
                  host.runtimes.length === 1 ? 'Connection actions' : 'Host actions'
                "
              >
                <app-icon name="more" [size]="14" />
              </button>
            </div>

            @if (isHostExpanded(host)) {
              @for (runtime of host.runtimes; track runtime.id) {
                @switch (runtime.status()) {
                  @case ('error') {
                    <div class="conn-error">
                      <app-icon name="error" [size]="13" />
                      <span class="ellipsis grow" [title]="runtime.errorText() ?? ''">{{
                        (host.runtimes.length > 1 ? runtime.config.name + ': ' : '') +
                          (runtime.errorText() ?? 'Connection failed')
                      }}</span>
                      @if (runtime.certificateTrustLink(); as link) {
                        <a
                          class="btn small"
                          [href]="link"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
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
                      <span class="ellipsis grow">{{
                        (host.runtimes.length > 1 ? runtime.config.name + ': ' : '') +
                          'Authentication required — see Settings'
                      }}</span>
                      <a class="btn small" routerLink="/settings">Open</a>
                    </div>
                  }
                  @case ('disabled') {
                    <div class="conn-status">
                      <app-icon name="zap" [size]="13" />
                      <span class="ellipsis grow">{{
                        host.runtimes.length > 1
                          ? runtime.config.name + ' disabled'
                          : 'Connection disabled'
                      }}</span>
                      <button type="button" class="btn small" (click)="runtime.setEnabled(true)">
                        Enable
                      </button>
                    </div>
                  }
                }
              }
              @if (hasEnabled(host)) {
                <div class="row-add">
                  <button type="button" class="add-btn" (click)="newSessionIn(host)">
                    <app-icon name="plus" [size]="11" /> New session in…
                  </button>
                </div>
                @if (isHostLoading(host)) {
                  <div class="conn-status"><span class="spinner"></span> Loading sessions…</div>
                }
                <app-rail-projects
                  [host]="host"
                  [activeCwd]="isActiveHost(host.alias) ? routeCwd() : null"
                />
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
      .conn-row .icon-btn,
      .connection-toggle .chevron {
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
    }
    .agent-name {
      color: var(--text-faint);
      font-size: 11.5px;
      flex: none;
      max-width: 50%;
    }
    .connection-toggle {
      display: flex;
      align-items: center;
      align-self: stretch;
      gap: 2px;
      text-align: start;
      border-radius: var(--radius-sm);
    }
    .connection-toggle:hover {
      background: var(--bg-hover);
    }
    .chevron {
      display: grid;
      place-items: center;
      flex: none;
      width: 18px;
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

  readonly hosts = this.connections.hosts;
  readonly openSession = this.sessionStore.current;

  private readonly routeConnection = computed(() => {
    this.navigated();
    return this.router.routerState.snapshot.root.firstChild?.paramMap.get('connectionId') ?? null;
  });

  private readonly activeHostAlias = computed(() => {
    const id = this.routeConnection();
    const runtime = id ? this.connections.get(id) : undefined;
    return runtime ? effectiveHostAlias(runtime.config) : null;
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
      const runtime = this.connections.get(connectionId);
      if (!runtime) return;
      const hostAlias = effectiveHostAlias(runtime.config);
      // Reveal ancestors even before the list arrives, without pinning them open.
      const ancestors = projectDirectories(normalizeCwd(cwd)).slice(0, -1);
      untracked(() =>
        this.connections.setHostProjectPathExpanded(
          hostAlias,
          ancestors.map((folder) => folder.cwd),
          true,
        ),
      );
    });
    effect(() => {
      const open = this.openSession();
      if (!open) return;
      // Track `hostAlias` so editing a connection's alias reveals the new host
      // and folder once, without pinning them open when the user collapses them.
      const hostAlias = effectiveHostAlias(open.connection.config);
      const ancestors = projectDirectories(normalizeCwd(open.cwd)).slice(0, -1);
      untracked(() => {
        if (!this.connections.isHostExpanded(hostAlias)) {
          this.connections.revealHost(hostAlias);
        }
        this.connections.setHostProjectPathExpanded(
          hostAlias,
          [...ancestors.map((folder) => folder.cwd), open.cwd],
          true,
        );
        const runtime = this.connections.get(open.connection.id);
        const parent = runtime?.subagents.associationOf(open.sessionId)?.parentSessionId;
        if (runtime && parent && !runtime.isSubagentGroupExpanded(parent)) {
          runtime.setSubagentGroupExpanded(parent, true);
        }
      });
    });
  }

  isHostExpanded(host: HostGroup): boolean {
    return this.connections.isHostExpanded(host.alias);
  }

  toggleHost(host: HostGroup): void {
    this.connections.setHostExpanded(host.alias, !this.isHostExpanded(host));
  }

  isActiveHost(alias: string): boolean {
    return this.activeHostAlias() === alias;
  }

  allDisabled(host: HostGroup): boolean {
    return host.runtimes.every((rt) => rt.status() === 'disabled');
  }

  hasEnabled(host: HostGroup): boolean {
    return enabledHostRuntimes(host.runtimes).length > 0;
  }

  isHostLoading(host: HostGroup): boolean {
    return (
      host.projects.length === 0 && enabledHostRuntimes(host.runtimes).some((rt) => rt.listing())
    );
  }

  private singleConnIcon(runtime: ConnectionRuntime, expanded: boolean): string | null {
    switch (runtime.status()) {
      case 'ready':
        return expanded ? 'chevronDown' : 'chevronRight';
      case 'auth-required':
        return 'key';
      case 'connecting':
      case 'initializing':
      case 'reconnecting':
        return null;
      default:
        return 'plugOff';
    }
  }

  hostIcon(host: HostGroup): string | null {
    const expanded = this.isHostExpanded(host);
    if (host.runtimes.length === 1) return this.singleConnIcon(host.runtimes[0], expanded);
    const enabled = host.runtimes.filter((rt) => rt.status() !== 'disabled');
    if (enabled.length === 0) return 'plugOff';
    if (enabled.some((rt) => rt.status() === 'ready')) {
      return expanded ? 'chevronDown' : 'chevronRight';
    }
    if (
      enabled.some((rt) => {
        const s = rt.status();
        return s === 'connecting' || s === 'initializing' || s === 'reconnecting';
      })
    ) {
      return null;
    }
    if (enabled.every((rt) => rt.status() === 'auth-required')) return 'key';
    return 'plugOff';
  }

  hostIconSize(host: HostGroup): number {
    const icon = this.hostIcon(host);
    return icon === 'chevronDown' || icon === 'chevronRight' ? 12 : 13;
  }

  hostTone(host: HostGroup): 'danger' | 'warn' | null {
    const enabled = host.runtimes.filter((rt) => rt.status() !== 'disabled');
    if (enabled.length === 0) return null;
    if (enabled.some((rt) => rt.status() === 'ready')) return null;
    if (enabled.every((rt) => rt.status() === 'error')) return 'danger';
    if (enabled.every((rt) => rt.status() === 'auth-required')) return 'warn';
    if (enabled.some((rt) => rt.status() === 'error')) return 'danger';
    if (enabled.some((rt) => rt.status() === 'auth-required')) return 'warn';
    return null;
  }

  hostMeta(host: HostGroup): string {
    if (host.runtimes.length === 1) {
      const rt = host.runtimes[0];
      const info = formatAgentInfo(rt);
      if (rt.config.name !== host.alias) {
        return info ? `${rt.config.name} · ${info}` : rt.config.name;
      }
      return info;
    }
    return `${host.runtimes.length} connections`;
  }

  hostTooltip(host: HostGroup): string {
    const expanded = this.isHostExpanded(host);
    if (host.runtimes.length === 1) {
      const runtime = host.runtimes[0];
      switch (runtime.status()) {
        case 'ready':
          return expanded ? 'Connected — collapse' : 'Connected — expand';
        case 'connecting':
        case 'initializing':
          return 'Connecting…';
        case 'reconnecting':
          return `${runtime.errorText() ?? 'Connection lost'} — reconnecting…`;
        case 'auth-required':
          return 'Authentication required — see Settings';
        case 'error':
          return `${runtime.errorText() ?? 'Connection failed'} — ${expanded ? 'collapse' : 'expand to reconnect'}`;
        case 'disabled':
          return expanded
            ? 'Connection disabled — collapse'
            : 'Connection disabled — expand to enable';
        default:
          return 'Not connected — click to connect';
      }
    }
    const summary = host.runtimes.map((rt) => `${rt.config.name} (${rt.status()})`).join(', ');
    return `${summary} — ${expanded ? 'collapse' : 'expand'}`;
  }

  hostMenu(host: HostGroup, event: Event): void {
    event.stopPropagation();
    if (host.runtimes.length === 1) {
      const runtime = host.runtimes[0];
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
      return;
    }
    this.menu.open(event.target as HTMLElement, [
      {
        label: 'Refresh all sessions',
        icon: 'refresh',
        action: () => {
          for (const rt of enabledHostRuntimes(host.runtimes)) void rt.refresh();
        },
      },
      {
        label: 'Reconnect all',
        icon: 'plug',
        action: () => {
          for (const rt of enabledHostRuntimes(host.runtimes)) rt.reconnect();
        },
      },
      { separator: true },
      { heading: 'Connections' },
      ...host.runtimes.map((rt) => ({
        label: rt.config.name,
        hint: rt.status(),
        icon: 'edit',
        action: () => void this.router.navigate(['/settings'], { fragment: rt.id }),
      })),
    ]);
  }

  newSessionIn(host: HostGroup): void {
    const eligible = enabledHostRuntimes(host.runtimes);
    if (eligible.length === 0) return;
    void this.router.navigate(['/settings', 'add-project', eligible[0].id]);
  }
}
