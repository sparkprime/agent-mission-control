/**
 * The transcript: `SessionModel.timeline` turned into segments, plus the
 * scrolling that makes a long, growing, replaceable timeline comfortable to
 * read. Entity rendering is in `entities/`.
 *
 * **Segments.** One per entity: every tool call is its own row
 * (`entities/tool-call.ts`), which opens as this tab last left it. The
 * toolbar's expand-all and collapse-all buttons set every tool call.
 *
 * **Requests from the agent** are not timeline entities. A permission request
 * renders right after the tool call it concerns; one with no tool call, or
 * whose tool call is not in the timeline, and every elicitation, goes at the
 * end. A request is positioned by tool call id. Answered, a question is
 * replaced by its green record (`entities/answer.ts`), a timeline entity
 * inserted where the form stood, so the agent's reply follows it. Notices
 * (live-only banners) also render after the timeline rather than at the point
 * they arrived, followed by dim one-line notes such as "The agent withdrew a
 * request."
 *
 * **Sticking to the bottom.** While the reader is within 48px of the bottom the
 * view follows growth: new entities, streamed text, expansions, a taller
 * composer, a pane the on-screen keyboard resizes. Anything that resizes the
 * content counts, so a `ResizeObserver` does the following, not the entity
 * count. A move up disengages the follow however small — with the keyboard up
 * the pane can be shorter than the 48px band, and a swipe inside it must not
 * stay armed for the next keyboard resize to snap the view back down. Scrolled
 * up, nothing moves; a "Jump to latest" pill appears with a count of entities
 * that arrived meanwhile, and coming back within 48px of the bottom re-arms.
 *
 * **Anchor across replays.** Opening a session, or reconnecting, replaces the
 * model wholesale. During navigation the briefly empty DOM can clamp scroll;
 * a reconnect keeps the old rows until the new model is ready. The
 * transcript outlives session switches, so it remembers per session the first
 * visible entity key and whether the reader was at the bottom. When a new
 * model arrives (the `generation` input changes) a reader who was scrolled up
 * is put back on that key once the replay renders, and held there for about a
 * second while code highlighting and estimated heights settle; a reader at the
 * bottom is re-pinned to the bottom instead. A real scroll or "Jump to latest"
 * ends the hold. Entity keys are stable across replays, which is what makes
 * this possible. Live updates never restore anything, or a reader scrolled up
 * would be dragged back whenever a message arrived.
 *
 * **Prompt navigation.** The user's own messages, and the questions they
 * answered, are landmarks: the toolbar buttons and Alt+Up / Alt+Down step to
 * the previous or next one. Alt+arrows are left alone while the focus is in a
 * non-empty text field.
 *
 * Every entity wrapper has `content-visibility: auto` instead of the list being
 * virtualised: see `docs/decisions/transcript-not-virtualized.md`.
 */
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
  signal,
  TemplateRef,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type {
  AnswerEntity,
  Entity,
  MessageEntity,
  SessionCursor,
  ToolCallEntity,
} from '../../../core/acp/model/types';
import type { SessionModel } from '../../../core/state/session.model';
import { Icon } from '../../../ui/icon';
import { PersistenceStore } from '../../../core/persistence/local-storage';
import { SessionStore } from '../../../core/state/session.store';
import { anchorEntityKey } from '../../../core/state/reducers/cursor';
import { MessageEntityView } from './entities/message';
import { ThoughtEntityView } from './entities/thought';
import { ExpandBroadcast, ToolCallView } from './entities/tool-call';
import {
  CompactionEntityView,
  NoticeEntityView,
  SubagentEntityView,
  TerminalEntityView,
  UnknownEntityView,
} from './entities/misc';
import { ElicitationForm, PermissionCard } from './entities/requests';
import { AnswerEntityView } from './entities/answer';
import { ForkActions } from './entities/fork-actions';

/** Where a prompt lands when navigating to it: just below the top edge (px). */
const PROMPT_ALIGN = 12; // keep in step with `.entity.prompt { scroll-margin-top }`
/** How far from that line still counts as "at" the prompt (px). */
const PROMPT_TOLERANCE = 4;

type Segment =
  | { kind: 'message'; key: string; role: 'user' | 'agent'; entity: MessageEntity }
  | { kind: 'thought'; key: string; entity: MessageEntity }
  | { kind: 'tool'; key: string; entity: ToolCallEntity }
  | { kind: 'answer'; key: string; entity: AnswerEntity }
  | { kind: 'terminal'; key: string; entity: Extract<Entity, { kind: 'terminal' }> }
  | { kind: 'compaction'; key: string; entity: Extract<Entity, { kind: 'compaction' }> }
  | {
      kind: 'notice';
      key: string;
      entity: { notice: import('../../../core/acp/model/types').Notice };
    }
  | {
      kind: 'subagent';
      key: string;
      entity: import('../../../core/acp/model/types').SubagentEntity;
    }
  | { kind: 'unknown'; key: string; label: string; entity: unknown }
  | {
      kind: 'permission';
      key: string;
      request: import('../../../core/acp/model/types').PermissionRequest;
    }
  | {
      kind: 'elicitation';
      key: string;
      request: import('../../../core/acp/model/types').ElicitationRequest;
    };

@Component({
  selector: 'app-transcript',
  providers: [ExpandBroadcast],
  host: { '(document:keydown)': 'onKeydown($event)' },
  imports: [
    Icon,
    NgTemplateOutlet,
    MessageEntityView,
    ThoughtEntityView,
    ToolCallView,
    TerminalEntityView,
    CompactionEntityView,
    NoticeEntityView,
    SubagentEntityView,
    UnknownEntityView,
    PermissionCard,
    ElicitationForm,
    AnswerEntityView,
    ForkActions,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="transcript-scroll" #scroll (scroll)="onScroll()">
      <div class="transcript-inner" #inner>
        @for (segment of segments(); track segment.key) {
          @switch (segment.kind) {
            @case ('message') {
              <div
                class="entity"
                [class.prompt]="segment.role === 'user'"
                [class.forkable]="canFork() && !!spot(segment.key)"
                [attr.data-key]="segment.key"
              >
                @if (canFork() && spot(segment.key); as spot) {
                  <app-fork-actions
                    [after]="spot.after ?? null"
                    [before]="segment.role === 'user' ? (spot.before ?? null) : null"
                    [message]="segment.role === 'user' ? segment.entity : null"
                  />
                }
                <app-message-entity
                  [entity]="segment.entity"
                  [showDeliveryStatus]="
                    !!segment.entity.deliveryUnconfirmed && model().phase() !== 'disconnected'
                  "
                />
              </div>
            }
            @case ('thought') {
              <div
                class="entity"
                [class.forkable]="canFork() && !!spot(segment.key)"
                [attr.data-key]="segment.key"
              >
                @if (canFork() && spot(segment.key); as spot) {
                  <app-fork-actions [after]="spot.after ?? null" />
                }
                <app-thought-entity [entity]="segment.entity" [sessionId]="model().sessionId" />
              </div>
            }
            @case ('tool') {
              <div
                class="entity tools"
                [class.forkable]="canFork() && !!spot(segment.key)"
                [attr.data-key]="segment.key"
              >
                @if (canFork() && spot(segment.key); as spot) {
                  <app-fork-actions [after]="spot.after ?? null" />
                }
                <app-tool-call [entity]="segment.entity" [sessionId]="model().sessionId" />
              </div>
            }
            @case ('answer') {
              <div class="entity prompt" [attr.data-key]="segment.key">
                <app-answer-entity [entity]="segment.entity" />
              </div>
            }
            @case ('terminal') {
              <div class="entity" [attr.data-key]="segment.key">
                <app-terminal-entity [entity]="segment.entity" />
              </div>
            }
            @case ('compaction') {
              <div
                class="entity"
                [class.forkable]="canFork() && !!spot(segment.key)"
                [attr.data-key]="segment.key"
              >
                @if (canFork() && spot(segment.key); as spot) {
                  <app-fork-actions [after]="spot.after ?? null" />
                }
                <app-compaction-entity [entity]="segment.entity" />
              </div>
            }
            @case ('notice') {
              <div class="entity" [attr.data-key]="segment.key">
                <app-notice-entity [notice]="segment.entity.notice" />
              </div>
            }
            @case ('subagent') {
              <div class="entity" [attr.data-key]="segment.key">
                <app-subagent-entity
                  [entity]="segment.entity"
                  [connectionId]="connectionId()"
                  [parentCwd]="model().cwd"
                />
              </div>
            }
            @case ('unknown') {
              <div class="entity" [attr.data-key]="segment.key">
                <app-unknown-entity [raw]="segment.entity" [label]="segment.label" />
              </div>
            }
            @case ('permission') {
              <app-permission-card [request]="segment.request" />
            }
            @case ('elicitation') {
              <app-elicitation-form [request]="segment.request" />
            }
          }
        }
        @for (note of model().dismissedNotes(); track $index) {
          <div class="note-line">{{ note }}</div>
        }
        @if (
          model().entityCount() === 0 &&
          model().phase() === 'ready' &&
          model().pending().length === 0
        ) {
          <div class="empty">No messages yet — say something below.</div>
        }
      </div>
    </div>

    @if (!controlsInHeader()) {
      <ng-container [ngTemplateOutlet]="controlsTemplate" />
    }

    <ng-template #controlsTemplate>
      <div class="transcript-tools" role="group" aria-label="Transcript controls">
        <button
          type="button"
          class="icon-btn"
          (click)="jumpToPrompt(-1)"
          [disabled]="!hasPreviousPrompt()"
          title="Previous prompt (Alt+↑)"
          aria-label="Previous prompt"
        >
          <app-icon name="arrowUp" [size]="14" />
        </button>
        <button
          type="button"
          class="icon-btn"
          (click)="jumpToPrompt(1)"
          [disabled]="!hasNextPrompt()"
          title="Next prompt (Alt+↓)"
          aria-label="Next prompt"
        >
          <app-icon name="arrowDown" [size]="14" />
        </button>
        <span class="tools-sep" aria-hidden="true"></span>
        <button
          type="button"
          class="icon-btn"
          (click)="broadcast.broadcast(false)"
          title="Collapse all tool calls"
          aria-label="Collapse all"
        >
          <app-icon name="collapseAll" [size]="14" />
        </button>
        <button
          type="button"
          class="icon-btn"
          (click)="broadcast.broadcast(true)"
          title="Expand all tool calls"
          aria-label="Expand all"
        >
          <app-icon name="expandAll" [size]="14" />
        </button>
      </div>
    </ng-template>

    @if (!atBottom()) {
      <button type="button" class="jump" (click)="scrollToBottom()" aria-label="Jump to latest">
        <app-icon name="arrowDown" [size]="12" />
        @if (unseen() > 0) {
          <span class="badge accent">{{ unseen() }}</span>
        }
        Jump to latest
      </button>
    }
  `,
  styles: `
    :host {
      position: relative;
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
    }
    .transcript-scroll {
      flex: 1 1 auto;
      min-height: 0;
    }
    .transcript-inner {
      max-width: var(--content-width);
      margin: 0 auto;
      padding: var(--pad-lg) var(--pad-xl) 32px;
    }
    .transcript-tools {
      position: absolute;
      top: var(--pad-md);
      right: var(--pad-lg);
      display: flex;
      gap: 2px;
      padding: 2px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--bg);
      opacity: 0.85;
    }
    .transcript-tools:hover {
      opacity: 1;
    }
    @media (width <= 600px) {
      .transcript-inner {
        padding: var(--pad-lg);
      }
      .transcript-tools {
        position: static;
        padding: 0;
        border: 0;
        opacity: 1;
      }
      .transcript-tools .icon-btn {
        width: 32px;
        height: 36px;
      }
    }
    .jump {
      position: absolute;
      bottom: 14px;
      left: 50%;
      transform: translateX(-50%);
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 14px;
      font-size: 12.5px;
      font-weight: 500;
      border-radius: 999px;
      border: 1px solid var(--border-strong);
      background: var(--bg-raised);
      box-shadow: var(--shadow-md);
    }
    .badge.accent {
      background: var(--bg-sunk);
      color: var(--text-muted);
    }
    .tools-sep {
      width: 1px;
      margin: 4px 2px;
      background: var(--border);
    }
    .entity.tools {
      padding-bottom: var(--pad-lg);
    }
    /* A run of tool calls reads as one block: only its last row keeps the
       bottom padding, so consecutive rows sit tight. */
    .entity.tools:has(+ .entity.tools) {
      padding-bottom: 0;
    }
    /* A row a fork cursor names (.forkable) carries hover actions at its
       top-right corner. Opacity, not visibility, hides them, so the keyboard
       can reach what the pointer reveals. content-visibility:auto already
       makes every row its own stacking context, so the z-index that lifts
       the actions above the floating transcript tools belongs to the row
       itself, and only while the actions are usable. */
    .entity.forkable {
      position: relative;
    }
    .entity.forkable:hover,
    .entity.forkable:focus-within {
      z-index: 3;
    }
    .entity app-fork-actions {
      position: absolute;
      top: 0;
      right: 0;
      opacity: 0;
      transition: opacity 120ms;
      pointer-events: none;
    }
    .entity.forkable:hover app-fork-actions,
    .entity app-fork-actions:focus-within {
      opacity: 1;
      pointer-events: auto;
    }
    /* The user's own words are the reliable landmarks — their messages, and
       the questions they answered: space them out, and let prompt navigation
       land just below the top edge. */
    .entity.prompt {
      margin-top: var(--pad-xl);
      scroll-margin-top: 12px;
    }
    .transcript-inner > .entity.prompt:first-child {
      margin-top: 0;
    }
    .note-line {
      color: var(--text-faint);
      font-size: 11.5px;
      padding: 2px 0;
      font-style: italic;
    }
    .empty {
      color: var(--text-faint);
      text-align: center;
      padding: 48px 0;
    }
  `,
})
export class Transcript implements OnDestroy {
  readonly model = input.required<SessionModel>();
  readonly generation = input(0);
  /** The connection the transcript's session belongs to (subagent card links). */
  readonly connectionId = input('');
  readonly controlsInHeader = input(false);
  readonly controls = viewChild<TemplateRef<unknown>>('controlsTemplate');

  private readonly persistence = inject(PersistenceStore);
  readonly broadcast = inject(ExpandBroadcast);
  private readonly scrollEl = viewChild.required<ElementRef<HTMLElement>>('scroll');
  private readonly innerEl = viewChild.required<ElementRef<HTMLElement>>('inner');

  readonly hasPreviousPrompt = signal(false);
  readonly hasNextPrompt = signal(false);
  private navFrame = 0;

  readonly atBottom = signal(true);
  /** `scrollTop` at the last scroll event: tells the reader moving up from content growing. */
  private lastScrollTop = 0;
  readonly unseen = signal(0);
  private lastCount = 0;
  private lastGeneration = 0;
  /** Anchor armed for the model being opened, restored when its replay lands. */
  private pendingAnchor: string | null = null;
  /**
   * Where the user left each session they read: first visible key and
   * whether they were at the bottom, stashed on every real scroll. The
   * component survives session switches, so this is keyed by session — a
   * sibling session's scroll events must not overwrite another's anchor.
   */
  private readonly positions = new Map<string, { atBottom: boolean; anchor: string }>();
  /**
   * While set, an armed or in-flight anchor restore owns the scroll:
   * neither the resize stick nor the unseen counter may race it to the
   * bottom while the replayed content renders — the observer callbacks and
   * the restore land in either order across the frames they share.
   */
  private restoring = false;
  /**
   * The entity key an in-flight restore is pinned to: the replayed
   * content's layout keeps settling after the restore lands — code blocks
   * highlighting, estimated heights resolving — so the stick re-pins the
   * anchor on each resize until the deadline passes. Past it, the view is
   * the reader's again.
   */
  private restoreKey: string | null = null;
  /** `performance.now()` past which a settling resize no longer re-pins. */
  private restoreDeadline = 0;

  /**
   * Sticks the view to the bottom while the user is at it: anything
   * that grows the content — a streamed chunk, an expansion, a note line —
   * resizes the observed elements, which the entity count alone does not
   * see. The container is watched too: the composer or plan panel changing
   * height resizes it.
   */
  private readonly stick =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          if (this.restoreKey) {
            if (performance.now() < this.restoreDeadline) {
              // The replayed layout is still settling: what moved sits above
              // the anchor as often as below it, so re-pin.
              this.restoreAnchor(this.restoreKey);
            } else {
              this.restoreKey = null;
            }
            return;
          }
          if (this.atBottom() && !this.restoring) this.scrollToBottom();
        });

  /** Timeline segments, with inline permission cards. */
  readonly segments = computed<Segment[]>(() => {
    const model = this.model();
    const keys = model.timeline();
    const segments: Segment[] = [];

    for (const key of keys) {
      const sig = model.entity(key);
      if (!sig) continue;
      const entity = sig();
      if (entity.kind === 'tool') {
        segments.push({ kind: 'tool', key, entity });
        continue;
      }
      if (entity.kind === 'answer') {
        segments.push({ kind: 'answer', key, entity });
        continue;
      }
      if (entity.kind === 'message') {
        if (entity.role === 'thought') {
          segments.push({ kind: 'thought', key, entity });
        } else {
          segments.push({ kind: 'message', key, role: entity.role, entity });
        }
      } else if (entity.kind === 'terminal') {
        segments.push({ kind: 'terminal', key, entity });
      } else if (entity.kind === 'compaction') {
        segments.push({ kind: 'compaction', key, entity });
      } else if (entity.kind === 'subagent') {
        segments.push({ kind: 'subagent', key, entity });
      } else if (entity.kind === 'unknown') {
        if (!key.startsWith('notice:')) {
          segments.push({ kind: 'unknown', key, label: genericLabel(key), entity: entity.raw });
        }
      }
    }

    // Notices are stored as unknown entities; they surface as banners after the timeline.
    for (const key of keys) {
      if (!key.startsWith('notice:')) continue;
      const sig = model.entity(key);
      const entity = sig?.();
      if (entity && entity.kind === 'unknown') {
        const raw = entity.raw as { notice?: import('../../../core/acp/model/types').Notice };
        if (raw?.notice) segments.push({ kind: 'notice', key, entity: { notice: raw.notice } });
      }
    }

    const pending = model.pending();
    const placed: Segment[] = [];
    const atToolCall = new Set<string | number>();
    for (const segment of segments) {
      placed.push(segment);
      if (segment.kind !== 'tool') continue;
      for (const request of pending) {
        if (
          request.kind === 'permission' &&
          request.toolCallId &&
          `tool:${request.toolCallId}` === segment.key
        ) {
          placed.push({ kind: 'permission', key: `permission:${request.requestId}`, request });
          atToolCall.add(request.requestId);
        }
      }
    }
    // Every request not placed at its tool call renders at the end of the
    // timeline: one without a tool call, and one whose call is not in the
    // timeline (yet). The agent is waiting on the answer either way.
    for (const request of pending) {
      if (request.kind === 'permission' && !atToolCall.has(request.requestId)) {
        placed.push({ kind: 'permission', key: `permission:${request.requestId}`, request });
      }
      if (request.kind === 'elicitation') {
        placed.push({ kind: 'elicitation', key: `elicitation:${request.requestId}`, request });
      }
    }
    return placed;
  });

  private readonly sessionStore = inject(SessionStore);

  /**
   * Whether the open session's agent can fork at all, and this session is no
   * subagent child (a child's history belongs to its parent). The header's
   * menu item reads the capability alone; the row actions need a cursor too.
   */
  readonly canFork = computed(() => {
    const open = this.sessionStore.current();
    const caps = open?.connection.capabilities();
    return !!caps?.session.fork && !open?.connection.subagents.associations().has(open.sessionId);
  });

  /**
   * The fork cursors that can be placed, by the entity key they sit at, so a
   * row offers its action without scanning the map per entity. A cursor with
   * no anchor, or one this client cannot place, offers nothing — the RFD
   * forbids guessing a position.
   */
  readonly forkSpots = computed(() => {
    const spots = new Map<string, { after?: SessionCursor; before?: SessionCursor }>();
    if (!this.canFork()) return spots;
    for (const cursor of this.model().cursors().values()) {
      if (!cursor.capabilities.fork || !cursor.anchor) continue;
      const key = anchorEntityKey(cursor.anchor);
      if (!key) continue;
      const spot = spots.get(key) ?? {};
      if (cursor.anchor.position === 'after' && !spot.after) spot.after = cursor;
      if (cursor.anchor.position === 'before' && !spot.before) spot.before = cursor;
      spots.set(key, spot);
    }
    return spots;
  });

  /** The fork cursors at one entity, or null when none names it. */
  spot(key: string): { after?: SessionCursor; before?: SessionCursor } | null {
    return this.forkSpots().get(key) ?? null;
  }
  constructor() {
    effect(() => {
      const count = this.model().entityCount();
      if (count !== this.lastCount) {
        if (this.atBottom() && count > this.lastCount) {
          requestAnimationFrame(() => this.scrollToBottom());
        } else if (count > this.lastCount && !this.restoring) {
          // An armed restore will scroll the replayed entities back into
          // view: they are history the reader has already seen, not unseen
          // updates.
          this.unseen.update((n) => n + 1);
        }
        this.lastCount = count;
      }
    });

    // Scroll position is preserved by entity key across replays. The
    // generation input changes when a different model is published. Arm the
    // stashed anchor and restore it once the replayed content has rendered. A reader pinned to the bottom is
    // re-pinned instead. Live updates change the count without a
    // generation; restoring on those would yank a scrolled-up reader back to
    // a stale anchor — the view jumping away whenever a message arrived.
    effect(() => {
      const generation = this.generation();
      const count = this.model().entityCount();
      if (generation !== this.lastGeneration) {
        this.lastGeneration = generation;
        const stashed = this.positions.get(this.model().sessionId);
        this.pendingAnchor = stashed && !stashed.atBottom ? stashed.anchor : null;
        // The reading position is per-session, and the swap invalidates the
        // view: re-derive `atBottom` from the stash, or it keeps the
        // previous session's value — pinned at that session's bottom — and
        // the sticky-bottom effect and the resize stick race the anchor
        // restore to the bottom of the replayed content. A stashed reader
        // was scrolled up, so the armed restore owns the scroll until it
        // lands. Nothing stashed: a fresh model is a fresh view — pin it to
        // the bottom when its replay publishes. Unseen counts do not carry
        // across sessions either.
        this.atBottom.set(!this.pendingAnchor);
        this.unseen.set(0);
        this.restoring = this.pendingAnchor !== null;
      }
      if (this.pendingAnchor && count > 0) {
        const anchor = this.pendingAnchor;
        this.pendingAnchor = null;
        this.restoring = true;
        this.restoreKey = anchor;
        this.restoreDeadline = performance.now() + 1_000;
        requestAnimationFrame(() => {
          this.restoring = false;
          this.restoreAnchor(anchor);
        });
      }
    });

    // Prompt navigation tracks what is on screen: re-check when the timeline
    // changes.
    effect(() => {
      this.model().entityCount();
      this.generation();
      this.scheduleNavUpdate();
    });

    afterNextRender(() => {
      this.stick?.observe(this.scrollEl().nativeElement);
      this.stick?.observe(this.innerEl().nativeElement);
    });
  }

  ngOnDestroy(): void {
    this.stick?.disconnect();
    cancelAnimationFrame(this.navFrame);
  }

  /**
   * Prompt navigation: the user's own messages are the transcript's
   * landmarks, so previous/next step between them.
   */
  jumpToPrompt(direction: -1 | 1): void {
    const target = this.promptRelativeTo(direction);
    if (!target) return;
    target.scrollIntoView({ block: 'start' });
    // Entities off-screen are laid out at an estimated height until they are
    // rendered, so settle once more after the jump.
    requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
  }

  onKeydown(event: KeyboardEvent): void {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    // Leave Alt+arrows alone while the user is editing text.
    const target = event.target as (HTMLElement & { value?: string }) | null;
    const editing =
      target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '');
    if (editing && target?.value !== '') return;
    event.preventDefault();
    this.jumpToPrompt(event.key === 'ArrowUp' ? -1 : 1);
  }

  /** The prompt before or after the one at the top of the view. */
  private promptRelativeTo(direction: -1 | 1): HTMLElement | undefined {
    const el = this.scrollEl().nativeElement;
    const line = el.getBoundingClientRect().top + PROMPT_ALIGN;
    const prompts = Array.from(el.querySelectorAll<HTMLElement>('.entity.prompt'));
    if (direction < 0) {
      return prompts.reverse().find((p) => p.getBoundingClientRect().top < line - PROMPT_TOLERANCE);
    }
    return prompts.find((p) => p.getBoundingClientRect().top > line + PROMPT_TOLERANCE);
  }

  private scheduleNavUpdate(): void {
    if (this.navFrame) return;
    this.navFrame = requestAnimationFrame(() => {
      this.navFrame = 0;
      this.hasPreviousPrompt.set(this.promptRelativeTo(-1) !== undefined);
      this.hasNextPrompt.set(this.promptRelativeTo(1) !== undefined);
    });
  }

  onScroll(): void {
    this.scheduleNavUpdate();
    // The scroll a model swap causes lands on an emptied DOM while the
    // armed anchor restore owns the scroll: an empty container is always
    // "at its bottom", which would pin `atBottom` back up and re-arm the
    // stick the restore is racing. Ignore scroll measurements until the
    // restore lands — its own scroll is then measured for real.
    const el = this.scrollEl().nativeElement;
    const movedUp = el.scrollTop < this.lastScrollTop;
    this.lastScrollTop = el.scrollTop;
    if (this.restoring) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    const bottom = gap < 48;
    // A pinned view that did not move up is not one the reader left: content
    // grew between our own scroll to the bottom and this event's
    // measurement, and the resize observer pins it again. Only a move up
    // unpins — however small: with the on-screen keyboard up the pane can be
    // shorter than the 48px follow band, and a short swipe inside the band
    // must still disengage the follow, or the next keyboard resize snaps the
    // view back to the bottom. A move up never re-arms it either; only coming
    // back down into the band does. The 1px floor keeps sub-pixel rounding
    // at the exact bottom from reading as a swipe.
    if (!bottom && this.atBottom() && !movedUp) return;
    this.atBottom.set(movedUp && gap > 1 ? false : bottom);
    if (bottom) this.unseen.set(0);
    const key = this.firstVisibleKey();
    // Only a real key stashes: the scroll a model swap causes lands
    // on an emptied DOM, and must not overwrite the position. What is
    // stashed is the live pin state, not the band: a swipe that disengaged
    // the follow inside the band must not read back as at the bottom when
    // the session is reopened.
    if (key) this.positions.set(this.model().sessionId, { atBottom: this.atBottom(), anchor: key });
  }

  scrollToBottom(): void {
    const el = this.scrollEl().nativeElement;
    el.scrollTop = el.scrollHeight;
    // An explicit jump to the latest wins over a still-settling anchor
    // restore: the reader asked for the bottom, not their old spot.
    this.restoreKey = null;
    this.atBottom.set(true);
    this.unseen.set(0);
  }

  private firstVisibleKey(): string | null {
    const el = this.scrollEl().nativeElement;
    const top = el.getBoundingClientRect().top;
    const children = el.querySelectorAll<HTMLElement>('[data-key]');
    for (const child of children) {
      const rect = child.getBoundingClientRect();
      if (rect.bottom > top + 8) {
        return child.getAttribute('data-key');
      }
    }
    return null;
  }

  private restoreAnchor(key: string): void {
    const el = this.scrollEl().nativeElement;
    const target = el.querySelector<HTMLElement>(`[data-key="${cssEscape(key)}"]`);
    if (target) {
      // The target's distance into the content, from the viewport-relative
      // offset: rect offsets are taken from the current scroll position, so
      // put the scroll back in. The target lands 4px inside the viewport top —
      // strictly inside `firstVisibleKey`'s 8px visibility line: the
      // sibling above ends on the target's own top edge, and at 8px exactly
      // the two sit on the threshold together, letting sub-pixel rounding
      // pick which key reads as "first visible".
      const intoContent =
        el.scrollTop + target.getBoundingClientRect().top - el.getBoundingClientRect().top;
      el.scrollTop = Math.max(0, intoContent - 4);
    }
    // The anchored entity is gone (replaced by replay): stay put.
  }
}

/** Friendly labels for generic pass-through entities. */
function genericLabel(key: string): string {
  if (key.startsWith('sessionMessage:')) return 'message from another session';
  return 'unrecognized update';
}

function cssEscape(value: string): string {
  return window.CSS && CSS.escape ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&');
}
