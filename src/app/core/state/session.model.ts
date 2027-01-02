/**
 * The state of one session open in this tab, as signals (design in
 * `docs/decisions/fine-grained-signals.md`). Everything arrives through
 * `apply`, which only routes: protocol behaviour lives in `reducers/`.
 *
 * Starts in phase `replaying`, where `apply` writes to private buffers and
 * `publishReplay` turns them into signals in one step. After that `apply` is
 * live: one event writes one signal. A model is never rewound: a reopen builds
 * a new one.
 *
 * The model also holds the one belief the reducers cannot: that a running
 * entity is still running. `reconcileActivity` ends the belief at an `idle`
 * report that does not list the entity as background work, `publishReplay`
 * marks what a replay leaves unfinished, `markDisconnected` marks everything
 * on socket loss, and any live update clears it. The rule and its
 * presentation are `docs/decisions/unreported-ends.md`.
 *
 * A model may start from a cached usage report (the constructor's seed, from
 * the shared document): every usage report the agent sends — replayed or live
 * — overwrites it, so the seed is only a floor, for agents that never replay
 * one and would otherwise show no context usage until their next turn ends.
 */
import { computed, signal, type WritableSignal } from '@angular/core';
import type {
  AnswerEntity,
  ContentBlock,
  Entity,
  MessageEntity,
  PendingRequest,
  Plan,
  SessionCursor,
  SessionEvent,
  SessionInfo,
  SubagentEntity,
  Usage,
} from '../acp/model/types';
import { isRunningEntity } from '../acp/model/types';
import type { CompactionEntity, TerminalEntity, ToolCallEntity } from '../acp/model/types';
import { keyForEvent } from './reducers/timeline';
import { reduceMessage } from './reducers/message';
import { reduceTool } from './reducers/tool';
import { reduceCompaction, reduceTerminal } from './reducers/misc';
import { reduceCursor } from './reducers/cursor';
import {
  initialSessionState,
  reduceSessionState,
  type SessionState,
} from './reducers/session-state';

export type SessionPhase = 'replaying' | 'ready' | 'disconnected' | 'error';

export class SessionModel {
  readonly sessionId: string;
  readonly cwd: string;

  /** Ordered entity keys; changes only when an entity is created. */
  readonly timeline = signal<readonly string[]>([]);
  /** Session-wide state (config, activity, info, usage...). */
  readonly state = signal<SessionState>(initialSessionState());
  /** Plan ids in arrival order. Plans are not timeline entities; read each with `plan(id)`. */
  readonly planIds = signal<readonly string[]>([]);
  /**
   * The session's cursors, keyed by id. Not timeline entities either: a
   * cursor names a position at an entity, so the view reads this map to
   * offer actions on the entities anchors place them at.
   */
  readonly cursors = signal<ReadonlyMap<string, SessionCursor>>(new Map());
  /** Permission and elicitation requests awaiting the user. Held only here: a reopen drops them. */
  readonly pending = signal<readonly PendingRequest[]>([]);
  /**
   * `replaying` until published; `disconnected` while the socket is down;
   * `error` when opening failed.
   */
  readonly phase = signal<SessionPhase>('replaying');
  readonly error = signal<string | null>(null);
  readonly replayed = signal(false);
  /** Notes shown in place of permission/elicitation requests the agent withdrew. */
  readonly dismissedNotes = signal<readonly string[]>([]);

  private readonly entitySignals = new Map<string, WritableSignal<Entity>>();
  private readonly planSignals = new Map<string, WritableSignal<Plan>>();
  /** Mirror of `timeline` for O(1) membership. */
  private readonly timelineKeys = new Set<string>();

  // Replay buffers: plain data, no signal writes. Null once published.
  private replayEntities: Map<string, Entity> | null = new Map();
  private replayTimeline: string[] = [];
  private readonly replayTimelineKeys = new Set<string>();
  private replayPlans: Map<string, Plan> | null = new Map();
  private replayCursors: Map<string, SessionCursor> | null = new Map();
  private replayState: SessionState | null = initialSessionState();

  /** The cached usage report this model started from, if any. */
  private readonly seededUsage: Usage | undefined;

  constructor(sessionId: string, cwd: string, seedUsage?: Usage) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.seededUsage = seedUsage;
    if (seedUsage) {
      this.state.set(this.initialSeededState());
      this.replayState = this.initialSeededState();
    }
  }

  /** `initialSessionState`, with the seed's usage when there is one. */
  private initialSeededState(): SessionState {
    return this.seededUsage
      ? { ...initialSessionState(), usage: this.seededUsage }
      : initialSessionState();
  }

  entity(key: string): WritableSignal<Entity> | undefined {
    return this.entitySignals.get(key);
  }

  plan(id: string): WritableSignal<Plan> | undefined {
    return this.planSignals.get(id);
  }

  /**
   * Ends replay: creates the signals from the buffers and moves to `ready`.
   * Called by whoever issued the load, once its response has arrived, so
   * live events in between are buffered too. Replayed messages are marked
   * not streaming.
   */
  publishReplay(): void {
    if (this.replayEntities) {
      for (const [key, entity] of this.replayEntities) {
        // A replay can end mid-story, on a call or terminal the agent never
        // reported finished: marked, not spun (`docs/decisions/unreported-ends.md`).
        const replayed = unconfirmIfRunning(entity);
        if (replayed.kind === 'message') {
          this.entitySignals.set(key, signal<Entity>({ ...replayed, streaming: false }));
        } else {
          this.entitySignals.set(key, signal<Entity>(replayed));
        }
      }
      this.timeline.set(this.replayTimeline);
      this.timelineKeys.clear();
      for (const key of this.replayTimeline) this.timelineKeys.add(key);
      this.replayed.set(true);
    }
    if (this.replayPlans) {
      for (const [id, plan] of this.replayPlans) {
        this.planSignals.set(id, signal<Plan>(plan));
      }
      this.planIds.set([...this.replayPlans.keys()]);
    }
    if (this.replayCursors) {
      this.cursors.set(this.replayCursors);
    }
    if (this.replayState) {
      this.state.set(this.replayState);
    }
    this.replayEntities = null;
    this.replayTimeline = [];
    this.replayPlans = null;
    this.replayCursors = null;
    this.replayState = null;
    this.phase.set('ready');
  }

  /** The replay was cut short: drop the partial buffers. The seed survives. */
  discardReplay(): void {
    this.replayEntities = new Map();
    this.replayTimeline = [];
    this.replayTimelineKeys.clear();
    this.replayPlans = new Map();
    this.replayCursors = new Map();
    this.replayState = this.initialSeededState();
  }

  apply(event: SessionEvent): void {
    // Notices are live-only; drop them during replay.
    if (event.t === 'notice' && this.replayEntities) return;

    if (this.replayEntities) {
      this.applyToBuffers(event);
    } else {
      this.applyLive(event);
    }
  }

  // -- live application -----------------------------------------------------

  private applyLive(event: SessionEvent): void {
    const key = keyForEvent(event);
    if (key) {
      // Any entity event supersedes whatever was streaming: only the
      // newest message owns a spinner, so a thought stops spinning as soon
      // as a later thought, tool call or terminal is updated — not only
      // when the whole turn ends. The event's own entity is exempt (a
      // streamed chunk keeps its message streaming), and so is a user
      // message: a locally-inserted or echoed prompt is not the agent
      // moving on, and a thought streaming behind it keeps its spinner.
      if (event.t !== 'message' || event.role !== 'user') this.finalizeStreamingMessages(key);
      const existing = this.entitySignals.get(key);
      const current = existing?.() as Entity | undefined;
      const next =
        event.t === 'notice' ? this.noticeEntity(event) : this.reduceEntity(current, event, true);
      if (next !== undefined) {
        if (existing) {
          existing.set(next);
        } else {
          this.entitySignals.set(key, signal<Entity>(next));
        }
        // Only a creation changes the timeline.
        if (!this.timelineKeys.has(key)) {
          this.timelineKeys.add(key);
          this.timeline.set([...this.timeline(), key]);
        }
      }
      return;
    }

    switch (event.t) {
      case 'plan': {
        const existing = this.planSignals.get(event.id);
        if (existing) {
          existing.set(event.plan);
        } else {
          this.planSignals.set(event.id, signal<Plan>(event.plan));
          this.planIds.set([...this.planIds(), event.id]);
        }
        return;
      }
      case 'cursor': {
        this.cursors.set(reduceCursor(this.cursors(), event.id, event.patch));
        return;
      }
      case 'planRemoved': {
        if (this.planSignals.has(event.id)) {
          this.planSignals.delete(event.id);
          this.planIds.set(this.planIds().filter((id) => id !== event.id));
        }
        return;
      }
      case 'activity': {
        const next = reduceSessionState(this.state(), event);
        this.state.set(next);
        if (event.state === 'idle') this.finalizeStreamingMessages();
        this.reconcileActivity(event);
        return;
      }
      default: {
        this.state.set(reduceSessionState(this.state(), event));
        return;
      }
    }
  }

  private reduceEntity(
    current: Entity | undefined,
    event: SessionEvent,
    live: boolean,
  ): Entity | undefined {
    switch (event.t) {
      case 'message':
        return reduceMessage(current as MessageEntity | undefined, event);
      case 'tool':
      case 'toolContentChunk':
        return reduceTool(current as ToolCallEntity | undefined, event, live);
      case 'terminal':
      case 'terminalOutput':
        return reduceTerminal(current as TerminalEntity | undefined, event, live);
      case 'compaction':
      case 'compactionSummary':
        return reduceCompaction(current as CompactionEntity | undefined, event);
      case 'subagent':
        return current === undefined || current.kind !== 'subagent'
          ? {
              kind: 'subagent',
              id: event.patch.sessionId,
              parentSessionId: event.parentSessionId,
              title: event.patch.title ?? null,
              description: event.patch.description ?? null,
              cwd: event.patch.cwd ?? null,
              state: event.patch.state ?? null,
            }
          : reduceSubagent(current, event);
      default: {
        // Session-directed messages and unknown update types are kept and
        // shown generically.
        if (current) return current;
        if (event.t === 'sessionMessage' || event.t === 'unknown') {
          return { kind: 'unknown', id: 'generic', raw: event.raw };
        }
        return current;
      }
    }
  }

  /** Notices are stored as wrapped entities under `notice:<n>` keys. */
  private noticeEntity(event: Extract<SessionEvent, { t: 'notice' }>): Entity {
    return { kind: 'unknown', id: `notice`, raw: { notice: event.notice } };
  }

  /**
   * Mark every streaming message complete — the turn went idle, or a newer
   * entity superseded what was streaming. Local messages never stream.
   * `except` keeps an entity of its own (a chunk just appended to it).
   */
  private finalizeStreamingMessages(except?: string): void {
    for (const [key, sig] of this.entitySignals) {
      if (key === except) continue;
      const entity = sig();
      if (entity.kind === 'message' && entity.streaming && !entity.local) {
        sig.set({ ...entity, streaming: false });
      }
    }
  }

  // -- replay application (buffered) ----------------------------------------

  private applyToBuffers(event: SessionEvent): void {
    const key = keyForEvent(event);
    if (key) {
      const buffers = this.replayEntities!;
      const current = buffers.get(key);
      const next = this.reduceEntity(current, event, false);
      if (next !== undefined) {
        buffers.set(key, next);
        if (!this.replayTimelineKeys.has(key)) {
          this.replayTimelineKeys.add(key);
          this.replayTimeline.push(key);
        }
      }
      return;
    }
    switch (event.t) {
      case 'plan':
        this.replayPlans!.set(event.id, event.plan);
        return;
      case 'cursor':
        this.replayCursors = reduceCursor(this.replayCursors ?? new Map(), event.id, event.patch);
        return;
      case 'planRemoved':
        this.replayPlans!.delete(event.id);
        return;
      case 'activity':
        this.replayState = reduceSessionState(this.replayState!, event);
        return;
      default:
        this.replayState = reduceSessionState(this.replayState!, event);
        return;
    }
  }

  // -- optimistic local state -------------------------------------------------

  /**
   * Insert the just-sent user message under a temporary `local-` id and
   * return it. `reconcileLocalMessage` later swaps in the agent's id; if the
   * agent never acknowledges one, the local message stands.
   */
  insertLocalUserMessage(content: ContentBlock[]): string {
    const id = `local-${Math.random().toString(36).slice(2, 10)}`;
    const entity: MessageEntity = {
      kind: 'message',
      role: 'user',
      id,
      content,
      local: true,
      queued: false,
      streaming: false,
    };
    this.apply({ t: 'message', role: 'user', id, content });
    // mark as local after apply (apply would create a normal entity)
    const key = `message:user:${id}`;
    const sig = this.entitySignals.get(key);
    sig?.set(entity);
    return id;
  }

  /** Drops a local message the agent refused, so the transcript does not show a send that never happened. */
  discardLocalMessage(localId: string): void {
    const key = `message:user:${localId}`;
    if (!this.entitySignals.delete(key)) return;
    this.timelineKeys.delete(key);
    this.timeline.set(this.timeline().filter((k) => k !== key));
  }

  markPromptUnconfirmed(localId: string): void {
    const entry = this.entitySignals.get(`message:user:${localId}`);
    if (!entry) return;
    const message = entry();
    if (message.kind === 'message') entry.set({ ...message, deliveryUnconfirmed: true });
  }

  /** Keep interrupted sends unless the replay shows the prompt in its expected place. */
  keepUnconfirmedPrompts(previous: SessionModel): void {
    const prompts = previous.timeline().filter((key) => key.startsWith('message:user:'));
    const hasInterrupted = prompts.some((key) => {
      const message = previous.entity(key)?.();
      return message?.kind === 'message' && message.deliveryUnconfirmed;
    });
    if (!hasInterrupted) return;

    const replayedKeys = this.timeline();
    const replayedPrompts = replayedKeys.filter((key) => key.startsWith('message:user:'));
    const replayedPositions = new Map(replayedPrompts.map((key, index) => [key, index]));
    const previousPrompts = new Set(prompts);
    const unresolved: string[] = [];
    let nextPosition: number | undefined = 0;
    for (const key of prompts) {
      const message = previous.entity(key)?.();
      if (message?.kind !== 'message') continue;

      // A prompt already identified by the agent anchors the match. If it
      // is missing from replay, wait for another anchor before matching by content.
      if (!message.local) {
        const position = replayedPositions.get(key);
        nextPosition = position === undefined ? undefined : position + 1;
        continue;
      }

      // A local copy (including a completed send with no echo) can account
      // for the next replayed prompt. Consume it once so consecutive sends
      // can match even without agent ids, and repeated text needs its own row.
      const replayedKey = nextPosition === undefined ? undefined : replayedPrompts[nextPosition];
      const replayed = replayedKey === undefined ? undefined : this.entity(replayedKey)?.();
      if (
        nextPosition !== undefined &&
        replayedKey !== undefined &&
        !previousPrompts.has(replayedKey) &&
        replayed?.kind === 'message' &&
        JSON.stringify(replayed.content) === JSON.stringify(message.content)
      ) {
        nextPosition += 1;
        continue;
      }
      if (!message.deliveryUnconfirmed) continue;
      this.entitySignals.set(key, signal<Entity>(message));
      this.timelineKeys.add(key);
      unresolved.push(key);
    }
    if (unresolved.length) this.timeline.set([...replayedKeys, ...unresolved]);
  }

  /**
   * Rename a local message to the id the agent gave it. If the agent's own
   * copy already arrived, the local one is dropped (keeping its content when
   * the echo has none).
   */
  reconcileLocalMessage(localId: string, acknowledgedId: string): void {
    const oldKey = `message:user:${localId}`;
    const newKey = `message:user:${acknowledgedId}`;
    const existing = this.entitySignals.get(newKey);
    const local = this.entitySignals.get(oldKey);
    if (!local) return;
    if (existing) {
      // The agent's echo already arrived: merge content and drop the local copy.
      const echo = existing() as MessageEntity;
      const localEntity = local() as MessageEntity;
      if (echo.content.length === 0) {
        existing.set({ ...echo, content: localEntity.content });
      }
      this.entitySignals.delete(oldKey);
      this.timelineKeys.delete(oldKey);
      this.timeline.set(this.timeline().filter((k) => k !== oldKey));
      return;
    }
    const entity = local() as MessageEntity;
    this.entitySignals.delete(oldKey);
    // `queued: false`: the agent acknowledged the message, so it is no longer
    // held behind anything; the badge belongs to the unacknowledged local copy.
    this.entitySignals.set(
      newKey,
      signal<Entity>({
        ...entity,
        id: acknowledgedId,
        local: false,
        queued: false,
      }),
    );
    this.timelineKeys.delete(oldKey);
    this.timelineKeys.add(newKey);
    this.timeline.set(this.timeline().map((k) => (k === oldKey ? newKey : k)));
  }

  /**
   * The socket is gone: nothing the agent said still holds, and no end will be
   * reported while it is down. Every entity this model believed was running
   * is marked unconfirmed, without inventing an outcome — the same rule the
   * subagent registry applies to its associations on connection loss. A
   * reconnect builds a new model, and live work in this one clears the marks.
   */
  markDisconnected(): void {
    this.phase.set('disconnected');
    this.pending.set([]);
    const now = Date.now();
    for (const sig of this.entitySignals.values()) {
      const entity = sig();
      if (isRunningEntity(entity) && (entity.unconfirmedAt ?? null) === null) {
        sig.set({ ...entity, unconfirmedAt: now });
      }
    }
  }

  /**
   * An activity report is the agent speaking about its own work, and the one
   * place this client checks its belief that an entity is still running
   * (`docs/decisions/unreported-ends.md`):
   *
   * - `idle` ends the belief in anything the report does not list as
   *   background work: no end is coming for it. v1's synthesised idle always
   *   reports `background: []` — a v1 turn is request-scoped, so when the
   *   prompt response arrives, nothing of that turn can still be running.
   * - Any report that lists background work re-confirms the entities it
   *   names: one marked earlier goes back to running, until a boundary or a
   *   live update says otherwise again.
   */
  private reconcileActivity(event: Extract<SessionEvent, { t: 'activity' }>): void {
    if (event.background === undefined) return;
    const keep = new Set(event.background.map((b) => b.id));
    const marking = event.state === 'idle';
    const now = Date.now();
    for (const sig of this.entitySignals.values()) {
      const entity = sig();
      if (!isRunningEntity(entity)) continue;
      const unconfirmed = entity.unconfirmedAt ?? null;
      if (marking && !keep.has(entity.id) && unconfirmed === null) {
        sig.set({ ...entity, unconfirmedAt: now });
      } else if (keep.has(entity.id) && unconfirmed !== null) {
        sig.set({ ...entity, unconfirmedAt: null });
      }
    }
  }

  /** Mark the local message as queued behind a running turn. */
  setQueued(localId: string, queued: boolean): void {
    const sig = this.entitySignals.get(`message:user:${localId}`);
    const entity = sig?.();
    if (entity && entity.kind === 'message' && entity.local) {
      sig!.set({ ...entity, queued });
    }
  }

  // -- answered requests -------------------------------------------------------

  /**
   * Record a request this tab answered, as a timeline entity where the
   * request stood. The agent does not replay answers, so the record is this
   * model's own and dies with it (`docs/decisions/answered-requests.md`).
   */
  insertAnswer(answer: AnswerEntity): void {
    const key = `answer:${answer.id}`;
    if (this.replayEntities) {
      // Buffered like any replayed entity: `publishReplay` turns it into a
      // signal with the rest of the history.
      this.replayEntities.set(key, answer);
      if (!this.replayTimelineKeys.has(key)) {
        this.replayTimelineKeys.add(key);
        this.replayTimeline.push(key);
      }
      return;
    }
    this.entitySignals.set(key, signal<Entity>(answer));
    if (!this.timelineKeys.has(key)) {
      this.timelineKeys.add(key);
      this.timeline.set([...this.timeline(), key]);
    }
  }

  // -- pending requests -------------------------------------------------------

  addPending(request: PendingRequest): void {
    this.pending.set([...this.pending(), request]);
  }

  removePending(requestId: string | number | null): void {
    if (requestId === null) return;
    this.pending.set(this.pending().filter((r) => r.requestId !== requestId));
  }

  // -- helpers ----------------------------------------------------------------

  title(): string | null {
    return this.state().info.title ?? null;
  }

  readonly entityCount = computed(() => this.timeline().length);

  sessionInfo(): SessionInfo {
    return this.state().info;
  }
}

/**
 * Stamps a replayed entity the agent left unfinished as unconfirmed, so a
 * history that stops mid-call does not render as one still running.
 */
function unconfirmIfRunning(entity: Entity): Entity {
  return isRunningEntity(entity) ? { ...entity, unconfirmedAt: Date.now() } : entity;
}

/** Merges a subagent patch into its card in the parent's transcript. */
function reduceSubagent(
  current: SubagentEntity,
  event: Extract<SessionEvent, { t: 'subagent' }>,
): SubagentEntity {
  const p = event.patch;
  const next: SubagentEntity = { ...current };
  if ('title' in p) next.title = p.title ?? null;
  if ('description' in p) next.description = p.description ?? null;
  if ('cwd' in p) next.cwd = p.cwd ?? null;
  if ('state' in p) next.state = p.state ?? null;
  return next;
}
