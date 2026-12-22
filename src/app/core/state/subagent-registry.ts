import { signal } from '@angular/core';
import type {
  SubagentAssociation,
  SubagentPatch,
  SubagentSource,
  TaggedSessionEvent,
  ToolCallPatch,
} from '../acp/model/types';
import { sessionRefsIn } from '../acp/protocol/subagents';
import type { PersistedSubagent } from '../persistence/local-storage';
import { SessionModel } from './session.model';

/**
 * Which sessions of one connection are subagent children of which, and what is
 * currently known about them. Owned by that connection's `ConnectionRuntime`,
 * which feeds it every session event. The project index nests the rail by
 * `associations`, and `SessionStore` makes children read-only. How the agent
 * announces a child is normalised in `core/acp/protocol/subagents.ts`; this
 * module decides what those reports mean.
 *
 * **Sources.** `announced` (a `subagent_update` on the parent) outranks the
 * others: it upgrades an association learned any other way, and only an
 * announced child is opened as a passive model. `extension` (opencode's child
 * envelope) can also confirm an `inferred` link for the same parent. Inference
 * reads a delegation tool's arguments or result; a session reference from
 * another tool does not establish ownership.
 * Whatever the source, a child keeps the first parent it was given, and a
 * patch that would create a cycle is ignored.
 *
 * **Trust.** Identity and display fields are cached (see `PersistedSubagent`).
 * `cancel` and `state` are not: they are live-trust, set only by a patch that
 * arrives outside a replay window, and by the child's own activity events for
 * `state`. A cached or discarded association starts unconfirmed (`cancel`
 * false, `state` null), and no report means unconfirmed, never idle.
 *
 * **Replay window.** While a session's `session/load` or `session/resume` is in
 * flight, patches naming it or any of its descendants as parent are history:
 * they establish ownership but do not confirm `cancel` or `state`. Sending the load also discards what
 * was held for the parent's descendants (`discardDescendantState`), since the
 * replay refills it. Connection loss unconfirms every child but keeps the
 * associations, so the rail keeps its nesting.
 *
 * **Passive models.** An announced child cannot be loaded or resumed, so the
 * registry keeps a `SessionModel` per announced child that accumulates its
 * events from announcement onward. Opening the child attaches to that model
 * and requests nothing. Extension and inferred children are ordinary sessions
 * to their agent and open through the usual load path.
 *
 * **What a client cannot know.** A listed child that was never announced to
 * this browser carries no parent link in its own `session/list` entry or
 * replay (opencode strips the `_meta` that names the parent): the relationship
 * exists only in the parent's transcript and in live frames. The registry is
 * therefore parent-derived. A browser that has never opened the parent, and has
 * no cached association, shows the child as an ordinary session, which is the
 * honest rendering of what the agent reported. A child whose parent is not a
 * row of its project degrades to a root row (see `buildProjectIndex`).
 */
export class SubagentRegistry {
  /** Keyed by the child's session id. Replaced wholesale on every change. */
  readonly associations = signal<ReadonlyMap<string, SubagentAssociation>>(new Map());

  private readonly replaying = new Set<string>();
  private readonly childModels = new Map<string, SessionModel>();
  private readonly delegationCalls = new Map<string, Map<string, string | null>>();
  private disposed = false;

  constructor(
    private readonly deps: {
      cached: readonly PersistedSubagent[];
      /** The `cwd` of a session in the connection's session list, if listed. */
      listedCwd: (sessionId: string) => string | null;
      /** Called with the cacheable projection after each real change. */
      persist: (list: PersistedSubagent[]) => void;
    },
  ) {
    if (deps.cached.length === 0) return;
    const source = (s: string): SubagentSource =>
      s === 'announced' || s === 'inferred' ? s : 'extension';
    const map = new Map<string, SubagentAssociation>();
    for (const p of deps.cached) {
      map.set(p.sessionId, {
        sessionId: p.sessionId,
        parentSessionId: p.parentSessionId,
        title: p.title,
        description: p.description,
        cwd: p.cwd,
        additionalDirectories: p.additionalDirectories,
        cancel: false,
        state: null,
        source: source(p.source),
      });
    }
    this.associations.set(map);
  }

  /** The association for a session id, if this connection knows one. */
  associationOf(sessionId: string): SubagentAssociation | undefined {
    return this.associations().get(sessionId);
  }

  /**
   * Fold in cached associations from the shared document — what another tab
   * learned and persisted. Only children this registry does not know are
   * added, unconfirmed, and an `announced` entry arrives as `extension`: this
   * tab never saw the announcement frames, so the child has no passive model
   * to attach to, and as an ordinary session it opens through the usual load
   * path. Nothing is persisted: the cache is where these came from.
   */
  applyCache(cached: readonly PersistedSubagent[]): void {
    if (this.disposed || cached.length === 0) return;
    const map = new Map(this.associations());
    let changed = false;
    for (const p of cached) {
      if (map.has(p.sessionId)) continue;
      if (!this.isAcyclic(p.sessionId, p.parentSessionId)) continue;
      map.set(p.sessionId, {
        sessionId: p.sessionId,
        parentSessionId: p.parentSessionId,
        title: p.title,
        description: p.description,
        cwd: p.cwd,
        additionalDirectories: p.additionalDirectories,
        cancel: false,
        state: null,
        source: p.source === 'inferred' ? 'inferred' : 'extension',
      });
      changed = true;
    }
    if (changed) this.associations.set(map);
  }

  /** The children of a parent session, in announcement order. */
  childrenOf(parentSessionId: string): SubagentAssociation[] {
    return [...this.associations().values()].filter((a) => a.parentSessionId === parentSessionId);
  }

  /**
   * A child's effective `cwd`: its own when reported, else its parent's — the
   * protocol's inheritance rule for unreported directories.
   */
  effectiveChildCwd(assoc: SubagentAssociation): string | null {
    let current: SubagentAssociation | undefined = assoc;
    const seen = new Set<string>();
    while (current && !seen.has(current.sessionId)) {
      seen.add(current.sessionId);
      if (current.cwd) return current.cwd;
      const parent = this.associations().get(current.parentSessionId);
      if (!parent) return this.deps.listedCwd(current.parentSessionId);
      current = parent;
    }
    return null;
  }

  /**
   * Digest one session event: accumulate it into a passive model when no view
   * is subscribed to an announced child, apply announcements and tool-call
   * inference, mirror activity into the child's state, and close a replay
   * window at `replayComplete`.
   */
  observe(event: TaggedSessionEvent, hasSubscriber: boolean): void {
    const { sessionId } = event;
    const body = event.event;
    if (!hasSubscriber) {
      const assoc = this.associations().get(sessionId);
      if (assoc && assoc.source === 'announced') this.childModelFor(assoc).apply(body);
    }
    if (body.t === 'subagent') this.applyPatch(body.parentSessionId || sessionId, body.patch);
    if (body.t === 'tool') this.infer(sessionId, body.id, body.patch);
    if (body.t === 'activity' && this.associations().has(sessionId)) {
      // v2 mirrors a child's own `state_update` in the parent's announcement;
      // both reports are applied idempotently, so either may land first.
      this.setState(
        sessionId,
        body.state === 'unknown'
          ? { state: 'unknown' }
          : { state: body.state, stopReason: body.stopReason ?? null },
      );
    }
    if (body.t === 'replayComplete') this.replaying.delete(sessionId);
  }

  /**
   * Applies one subagent patch (announcement, envelope status or inference).
   * Ownership is durable and explicit reports supersede inference. A patch
   * that changes nothing (an envelope update re-asserting a known association)
   * is a no-op: no signal write, no persistence, no re-render.
   */
  applyPatch(parentSessionId: string, patch: SubagentPatch): void {
    if (this.disposed) return;
    if (!parentSessionId || !patch.sessionId) return;
    const current = this.associations();
    const existing = current.get(patch.sessionId);
    if (existing && existing.parentSessionId !== parentSessionId) return;
    if (existing && existing.source === 'announced' && patch.source !== 'announced') return;
    if (!existing && !this.isAcyclic(patch.sessionId, parentSessionId)) return;
    const live = !this.inReplay(parentSessionId);
    const next: SubagentAssociation = existing
      ? { ...existing }
      : {
          sessionId: patch.sessionId,
          parentSessionId,
          title: null,
          description: null,
          cwd: null,
          additionalDirectories: null,
          cancel: false,
          state: null,
          source: patch.source,
        };
    if (patch.source === 'announced' || next.source === 'inferred') next.source = patch.source;
    if ('title' in patch) next.title = patch.title ?? null;
    if ('description' in patch) next.description = patch.description ?? null;
    if ('cwd' in patch) next.cwd = patch.cwd ?? null;
    if ('additionalDirectories' in patch) {
      next.additionalDirectories = patch.additionalDirectories ?? null;
    }
    if (live) {
      if ('capabilities' in patch) next.cancel = patch.capabilities?.cancel === true;
      if ('state' in patch) next.state = patch.state ?? null;
    }
    if (existing && sameAssociation(existing, next)) return;
    const map = new Map(current);
    map.set(next.sessionId, next);
    this.associations.set(map);
    this.deps.persist([...map.values()].map(toPersistedSubagent));
  }

  /** Open a session's replay window: its children's patches are history until `replayComplete`. */
  beginReplay(sessionId: string): void {
    this.delegationCalls.delete(sessionId);
    this.replaying.add(sessionId);
  }

  /** Close a replay window that never reached `replayComplete` (the load failed). */
  endReplay(sessionId: string): void {
    this.replaying.delete(sessionId);
  }

  /** Replay windows belong to requests in flight on a socket; a dead socket has none. */
  clearReplays(): void {
    this.replaying.clear();
    this.delegationCalls.clear();
  }

  /** The passive model for an announced child, created on first use. */
  childModelFor(assoc: SubagentAssociation): SessionModel {
    let model = this.childModels.get(assoc.sessionId);
    if (!model) {
      model = new SessionModel(assoc.sessionId, this.effectiveChildCwd(assoc) ?? '');
      if (assoc.title) model.apply({ t: 'info', title: assoc.title });
      model.publishReplay();
      this.childModels.set(assoc.sessionId, model);
    }
    return model;
  }

  /**
   * Discard the state, capabilities and passive models held for a session's
   * descendants: each starts unconfirmed and permits nothing until a current
   * announcement says otherwise. Called whenever a load or resume goes out for
   * the root, since that replay refills them.
   */
  discardDescendantState(rootSessionId: string): void {
    const current = this.associations();
    const affected = new Set<string>();
    let frontier = new Set<string>([rootSessionId]);
    for (;;) {
      const next = new Set<string>();
      for (const assoc of current.values()) {
        if (frontier.has(assoc.parentSessionId) && !affected.has(assoc.sessionId)) {
          affected.add(assoc.sessionId);
          next.add(assoc.sessionId);
        }
      }
      if (next.size === 0) break;
      frontier = next;
    }
    if (affected.size === 0) return;
    const map = new Map(current);
    for (const id of affected) {
      const assoc = map.get(id);
      if (assoc) map.set(id, { ...assoc, state: null, cancel: false });
      this.childModels.delete(id);
    }
    this.associations.set(map);
  }

  /**
   * Connection loss: the last reported state is no longer confirmed activity,
   * so unconfirm it and withdraw capabilities without inventing an outcome.
   */
  unconfirmAll(): void {
    if (this.associations().size === 0) return;
    const map = new Map(this.associations());
    for (const [id, assoc] of map) map.set(id, { ...assoc, state: null, cancel: false });
    this.associations.set(map);
  }

  dispose(): void {
    this.disposed = true;
    this.childModels.clear();
    this.delegationCalls.clear();
  }

  private infer(parentSessionId: string, callId: string, patch: ToolCallPatch): void {
    let calls = this.delegationCalls.get(parentSessionId);
    if (patch.name === 'subagent' || patch.name === 'task') {
      if (!calls) {
        calls = new Map();
        this.delegationCalls.set(parentSessionId, calls);
      }
      if (!calls.has(callId)) calls.set(callId, null);
    } else if (patch.name !== undefined) {
      calls?.delete(callId);
    }
    if (!calls?.has(callId)) return;

    const description = (patch.rawInput as { description?: unknown } | null)?.description;
    if (typeof description === 'string') calls.set(callId, description);
    const title = calls.get(callId);
    const refs = [...sessionRefsIn(patch.rawInput), ...sessionRefsIn(patch.rawOutput)];
    for (const ref of new Set(refs)) {
      if (!ref || ref === parentSessionId) continue;
      const existing = this.associations().get(ref);
      if (existing && existing.source !== 'inferred') continue;
      const patch: SubagentPatch = { sessionId: ref, source: 'inferred' };
      if (title != null) patch.title = title;
      this.applyPatch(parentSessionId, patch);
    }
    if (patch.status === 'completed' || patch.status === 'failed' || patch.status === 'cancelled') {
      calls.delete(callId);
    }
    if (!calls.size) this.delegationCalls.delete(parentSessionId);
  }

  /**
   * Whether a parent's announcements are history: its own replay window is
   * open, or an ancestor's is. A replay of the root also replays what its
   * descendants announced, though only the root has a window.
   */
  private inReplay(sessionId: string): boolean {
    const seen = new Set<string>();
    let current: string | undefined = sessionId;
    while (current && !seen.has(current)) {
      if (this.replaying.has(current)) return true;
      seen.add(current);
      current = this.associations().get(current)?.parentSessionId;
    }
    return false;
  }

  private isAcyclic(childSessionId: string, parentSessionId: string): boolean {
    const seen = new Set<string>();
    let ancestor: string | undefined = parentSessionId;
    while (ancestor && !seen.has(ancestor)) {
      if (ancestor === childSessionId) return false;
      seen.add(ancestor);
      ancestor = this.associations().get(ancestor)?.parentSessionId;
    }
    return true;
  }

  private setState(sessionId: string, state: SubagentAssociation['state']): void {
    const current = this.associations();
    const existing = current.get(sessionId);
    if (!existing) return;
    const map = new Map(current);
    map.set(sessionId, { ...existing, state });
    this.associations.set(map);
  }
}

function sameAssociation(a: SubagentAssociation, b: SubagentAssociation): boolean {
  return (
    a.parentSessionId === b.parentSessionId &&
    a.source === b.source &&
    a.title === b.title &&
    a.description === b.description &&
    a.cwd === b.cwd &&
    (a.additionalDirectories?.join('\u0000') ?? '') ===
      (b.additionalDirectories?.join('\u0000') ?? '') &&
    a.cancel === b.cancel &&
    JSON.stringify(a.state ?? null) === JSON.stringify(b.state ?? null)
  );
}

function toPersistedSubagent(a: SubagentAssociation): PersistedSubagent {
  return {
    sessionId: a.sessionId,
    parentSessionId: a.parentSessionId,
    title: a.title,
    description: a.description,
    cwd: a.cwd,
    additionalDirectories: a.additionalDirectories,
    source: a.source,
  };
}
