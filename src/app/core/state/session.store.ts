/**
 * The session this tab shows, and every action on it. Opening, releasing and
 * the interactions (prompt, cancel, config, rename, permission answers) all go
 * through `SessionStore`; the lifecycle it implements is described in the
 * directory README.
 *
 * A session is read-only when `ConnectionRuntime.subagents` knows it as a
 * child: the store refuses prompt, config and rename, allows `session/cancel`
 * only while the child advertises it, and never closes or deletes it.
 *
 * Usage reports are cached: every report the open session receives is recorded
 * in the shared document (`ConnectionService.persistUsage`), and a newly opened
 * model is seeded from the cache, so a reload shows the last known context
 * usage even when the agent never replays one.
 *
 * Model picks are remembered per connection (`ConnectionService.persistModelPick`,
 * on every model-category option the user confirms) and a new session starts
 * on the newest pick the agent still offers (`applyRememberedModels`). See
 * `docs/decisions/recent-models.md`.
 */
import { inject, Injectable, signal, untracked } from '@angular/core';
import type {
  AnswerLine,
  ConfigOption,
  ContentBlock,
  PendingRequest,
  PermissionOutcome,
  SessionEvent,
  SubagentAssociation,
  TaggedSessionEvent,
} from '../acp/model/types';
import { rpcErrorDetail, type SessionApi } from '../acp/protocol/agent';
import { RpcError } from '../acp/transport/wire';
import { ConnectionService } from './connection.service';
import type { ConnectionRuntime } from './connection-runtime';
import { DraftStore } from './drafts';
import { SessionModel } from './session.model';
import { PersistenceStore } from '../persistence/local-storage';

/** How long "Stopping…" waits on a cancel whose outcome this tab cannot observe. */
const STOP_GRACE_MS = 3000;
/** If the handoff would keep more live updates, the first open replays instead. */
const MAX_CREATION_EVENTS = 256;

interface NewSessionHandoff {
  connection: ConnectionRuntime;
  api: SessionApi;
  sessionId: string;
  cwd: string;
  events: SessionEvent[];
  unsubscribe: () => void;
  ready: boolean;
}

export interface OpenSession {
  connection: ConnectionRuntime;
  sessionId: string;
  cwd: string;
  model: SessionModel;
  /** Increments each time the model is replaced by a reopen. */
  generation: number;
  /** Whether this tab ever sent a prompt to this session; an unprompted empty one may be deleted on release. */
  prompted: boolean;
  /**
   * Opening did not complete — the connect or the load failed, or the socket
   * dropped mid-replay. The model is then empty because nothing arrived, not
   * because the agent reported an empty session — `cleanup` stays false, so
   * no leave-cleanup can act on it — and `open` re-opens rather than
   * skipping the session as one already shown.
   */
  openFailed: boolean;
  /**
   * Leave-cleanup may delete this session on release. True only for an
   * unlaunched session — this tab created it (recorded at `session/new`),
   * this tab never prompted it, and a replay the agent answered with
   * nothing said nobody else typed into it either — or for this tab's own
   * record of a session it created and never loaded. Every other open — in
   * flight, failed, resumed without history, or a session this tab did not
   * create — holds false, so an open that knows nothing can never read as
   * an empty session. `release` re-checks what has happened since before
   * deleting.
   */
  cleanup: boolean;
  /**
   * The ids of the local user messages this tab sent and the agent has not
   * acknowledged yet, oldest first: an agent that queues prompts can hold
   * several, and acknowledges them in order.
   */
  pendingLocalIds: string[];
  unsubscribe?: () => void;
}

/** Holds the one session this tab shows; opening another releases it. */
@Injectable({ providedIn: 'root' })
export class SessionStore {
  private readonly connections = inject(ConnectionService);
  private readonly drafts = inject(DraftStore);
  private readonly persistence = inject(PersistenceStore);

  readonly current = signal<OpenSession | null>(null);
  /** Set when opening failed in a user-actionable way. */
  readonly openError = signal<{ title: string; detail?: string; keepSession?: boolean } | null>(
    null,
  );
  /** Client-side "Stopping…" state after the user pressed Stop; cleared when the agent reports idle. */
  readonly stopping = signal(false);
  /**
   * A prompt was refused by an agent that takes none during work, while this
   * tab saw no work: the agent is probably busy with something unreported.
   * Offers Stop in the composer; cleared by the next prompt, a cancel, or
   * work becoming visible.
   */
  readonly suspectedBusy = signal(false);
  /** Config option currently being applied. */
  readonly pendingOption = signal<string | null>(null);
  /** Prompt and configuration failures shown inline for the current session. */
  readonly sendError = signal<string | null>(null);
  /** `session/set_title` in flight. */
  readonly renaming = signal(false);
  /** Rename failures shown inline in the header. */
  readonly renameError = signal<string | null>(null);
  /** `session/fork` in flight. */
  readonly forking = signal(false);
  /** Fork failures shown inline in the header. */
  readonly forkError = signal<string | null>(null);

  private stopGrace: ReturnType<typeof setTimeout> | undefined;
  private readonly locallyCreated = new Set<string>();
  private newSessionHandoff: NewSessionHandoff | undefined;
  /** Session ids this tab's delete actions have removed on the agent. */
  private readonly deletedSessionIds = new Set<string>();
  private generation = 0;
  private reopening: OpenSession | null = null;

  get(connId: string): ConnectionRuntime | undefined {
    return this.connections.get(connId);
  }

  /**
   * Open a session, releasing the one already open. `cwd` is the route's
   * `d/:cwd` segment — the other half, with the session id, of the address
   * ACP needs to resume a session, so the route always carries it.
   */
  async open(connId: string, sessionId: string, cwd: string): Promise<void> {
    // `untracked`: the session page calls this from an effect, and the reads
    // and writes of `current` below must not become that effect's
    // dependencies, or every open would re-trigger itself.
    return untracked(() => this.openTracked(connId, sessionId, cwd));
  }

  private async openTracked(connId: string, sessionId: string, cwd: string): Promise<void> {
    const alreadyOpen = this.current();
    if (
      alreadyOpen &&
      alreadyOpen.connection.id === connId &&
      alreadyOpen.sessionId === sessionId
    ) {
      // This session is already the open one. A reconnect refires the
      // route's effect while the kept model's replacement is on its way;
      // that reopen owns the refire; releasing the kept model for a fresh
      // open would drop the transcript the reconnect is there to keep and
      // put a pending, unattested model in `current`.
      if (!alreadyOpen.openFailed) return; // shown, or its replacement is opening
      const pending = this.reopening;
      if (
        pending &&
        pending.connection.id === connId &&
        pending.sessionId === sessionId &&
        !pending.openFailed
      ) {
        return; // the kept transcript's replacement is in flight
      }
      // The kept transcript's reopen failed: retry it in place, as Retry
      // does, rather than through a fresh open that discards the model.
      // Announced children are the ordinary path's to re-open.
      const connection = this.connections.get(connId);
      const association = connection?.subagents.associations().get(sessionId);
      if (
        connection &&
        connection.config.enabled &&
        !(association && association.source === 'announced')
      ) {
        await this.openWithCwd(connection, sessionId, cwd.trim(), alreadyOpen);
        return;
      }
    }
    this.openError.set(null);
    this.stopping.set(false);
    this.suspectedBusy.set(false);
    clearTimeout(this.stopGrace);
    this.renameError.set(null);
    this.release();
    const connection = this.connections.get(connId);
    if (!connection || !connection.config.enabled) {
      this.openError.set({
        title: 'Connection not found',
        detail: 'The connection may have been removed.',
      });
      return;
    }

    // An announced subagent child cannot be loaded or resumed (the protocol
    // forbids both) and `session/list` does not return it. Its events arrive
    // on this connection by announcement, so the view is built from what has
    // reached (or will reach) the client.
    const association = connection.subagents.associations().get(sessionId);
    if (association && association.source === 'announced') {
      await this.openAnnouncedChild(connection, association);
      return;
    }

    await this.openWithCwd(connection, sessionId, cwd.trim());
  }

  /**
   * Opens an announced child session. No `session/load` or `session/resume`
   * is sent: the child's history arrives replayed with its parent's and its
   * live updates by announcement, so the view attaches to the registry's
   * passive model, which is already published.
   */
  private async openAnnouncedChild(
    connection: ConnectionRuntime,
    association: SubagentAssociation,
  ): Promise<void> {
    const sessionId = association.sessionId;
    // The passive model accumulated every child event since its announcement
    // (replayed with the parent's load, or live); the view attaches to it.
    const model = connection.subagents.childModelFor(association);
    const cwd = model.cwd;
    const open: OpenSession = {
      connection,
      sessionId,
      cwd,
      model,
      generation: ++this.generation,
      prompted: false,
      openFailed: false,
      // The passive model holds what has reached the client; its emptiness
      // is "nothing announced yet", not the agent's report.
      cleanup: false,
      pendingLocalIds: [],
    };
    const superseded = this.current();
    if (superseded) {
      superseded.unsubscribe?.();
      superseded.unsubscribe = undefined;
    }
    this.current.set(open);
    open.unsubscribe = this.attach(open, () => {
      // A reconnect changes nothing for an announced child: no replay was
      // requested and none may be; the model keeps accumulating.
      if (open.model.phase() === 'disconnected') open.model.phase.set('ready');
    });
    this.reattachHeld(open);
    try {
      await connection.ensureReady();
    } catch (err) {
      this.openError.set({ title: 'Could not connect', detail: describeError(err) });
      model.phase.set('error');
      open.openFailed = true;
    }
  }

  private async openWithCwd(
    connection: ConnectionRuntime,
    sessionId: string,
    cwd: string,
    previous?: OpenSession,
  ): Promise<void> {
    const handoff = this.newSessionHandoff;
    const fromCreation =
      !previous && handoff?.connection === connection && handoff.sessionId === sessionId;
    if (fromCreation) {
      this.newSessionHandoff = undefined;
      handoff.unsubscribe();
    }
    const useCreation =
      fromCreation &&
      handoff.ready &&
      handoff.cwd === cwd &&
      connection.status() === 'ready' &&
      connection.sessionApi() === handoff.api &&
      handoff.events.length < MAX_CREATION_EVENTS;
    const visible = previous?.model.replayed() ? previous : undefined;
    this.openError.set(null);
    // The cached usage report seeds the model; the agent's own reports,
    // replayed or live, overwrite it.
    const cached = this.connections.cachedUsage(connection.id, sessionId);
    const model = new SessionModel(sessionId, cwd, cached);
    // Seed the model with the connection's last known activity, so a session
    // that was working when this tab navigated away opens as working, one
    // that ended while away carries its stop reason, and one the connection
    // cannot observe (v1 after a socket drop) opens honestly `unknown`.
    // Whatever the agent re-reports overwrites it.
    const knownActivity = useCreation ? undefined : connection.activityOf(sessionId);
    if (knownActivity) {
      model.apply({
        t: 'activity',
        state: knownActivity.state,
        stopReason: knownActivity.stopReason,
        background: knownActivity.background,
      });
    }
    const open: OpenSession = {
      connection,
      sessionId,
      cwd,
      model,
      generation: ++this.generation,
      prompted: previous?.prompted ?? false,
      openFailed: false,
      // Never true on construction: the emptiness is attested by the
      // replay's answer, not by the open having been sent.
      cleanup: false,
      pendingLocalIds: [],
    };
    // A reopen (reconnect, retry) detaches the superseded session's listeners
    // without releasing it on the agent: the new model replaces the old
    // wholesale. The old model's requests died with the socket — the asks
    // failed on the agent's side — so they are not held: nothing could
    // answer them.
    const superseded = this.reopening ?? this.current();
    if (superseded) {
      superseded.unsubscribe?.();
      superseded.unsubscribe = undefined;
    }
    if (visible) {
      this.reopening = open;
      visible.openFailed = true; // The last visible history is not authority to delete on leave.
    } else {
      this.current.set(open);
    }
    open.unsubscribe = this.attach(open, () => {
      void this.openWithCwd(connection, sessionId, cwd, this.current() ?? undefined);
    });

    if (useCreation) {
      // The session is already active on this socket. These are live updates,
      // and their absence is not a history check for leave-cleanup.
      model.publishReplay();
      for (const event of handoff.events) this.applySessionEvent(open, event);
      this.reattachHeld(open);
      return;
    }

    const stillOpening = () => (this.reopening ?? this.current()) === open;
    const fail = (title: string, detail?: string) => {
      if (!stillOpening()) return;
      this.openError.set({ title, detail, keepSession: !!visible });
      (visible ?? open).model.phase.set('error');
      open.openFailed = true;
    };

    try {
      await connection.ensureReady();
    } catch (err) {
      fail('Could not connect', describeError(err));
      return;
    }
    if (!stillOpening()) return;

    const caps = connection.capabilities();
    const api = connection.sessionApi();
    if (!api || !caps) {
      fail('Connection is not ready');
      return;
    }

    if (!previous) {
      connection.addLocalSession({
        sessionId,
        cwd,
        title: null,
        updatedAt: new Date().toISOString(),
      });
    }

    // A session created in this tab on an agent that cannot resume cannot be
    // reopened: keep the locally created, empty model.
    const canReopen = caps.session.resumeWithReplay || caps.session.resume;
    if (!previous && !canReopen && this.locallyCreated.delete(sessionId)) {
      model.publishReplay();
      // This tab's own record: the session was created here and nothing
      // has been loaded into it.
      open.cleanup = true;
      this.reattachHeld(open);
      return;
    }

    try {
      // The load re-derives the session's children, so what was held for them
      // is discarded first.
      connection.subagents.discardDescendantState(sessionId);
      if (caps.session.resumeWithReplay) {
        // Until the response, subagent patches for this session are history,
        // and so is anything the replay carries about its own activity.
        connection.subagents.beginReplay(sessionId);
        connection.beginActivityReplay(sessionId);
        try {
          const result = await api.openWithReplay(sessionId, cwd);
          if (!stillOpening()) return;
          model.publishReplay();
          // The moment of knowledge: the agent has just said what the
          // session holds. Leave-cleanup eligibility is exactly "this tab
          // created it, and nothing was ever typed into it": creation is
          // recorded at `session/new`, this tab's prompts when they are
          // sent, and the replay answering empty is the agent's word that
          // nobody else typed either.
          open.cleanup =
            !open.prompted && this.locallyCreated.has(sessionId) && model.entityCount() === 0;
          if (result.configOptions) model.apply({ t: 'config', options: result.configOptions });
          if (result.commands) model.apply({ t: 'commands', commands: result.commands });
          this.reattachHeld(open);
        } finally {
          connection.subagents.endReplay(sessionId);
          connection.endActivityReplay(sessionId);
        }
      } else if (caps.session.resume) {
        connection.beginActivityReplay(sessionId);
        try {
          const result = await api.resumeWithoutReplay(sessionId, cwd);
          if (!stillOpening()) return;
          model.publishReplay();
          if (result.configOptions) model.apply({ t: 'config', options: result.configOptions });
          if (result.commands) model.apply({ t: 'commands', commands: result.commands });
          this.reattachHeld(open);
        } finally {
          connection.endActivityReplay(sessionId);
        }
      } else {
        fail('This agent cannot reopen sessions');
        return;
      }
      if (visible) {
        model.keepUnconfirmedPrompts(visible.model);
        this.reopening = null;
        this.current.set(open);
      }
    } catch (err) {
      if (!stillOpening()) return;
      if (isConnectionLost(err)) {
        // Truncated replay: discard the partial model; the reconnect path
        // reopens the session.
        model.discardReplay();
        model.markDisconnected();
        open.openFailed = true;
        return;
      }
      if (isSessionNotFound(err)) {
        fail('Session not found on this agent', 'It may have been deleted.');
        // The session is gone: its draft has nothing to come back to, and the
        // fallback row this tab kept for it (a session the agent never
        // listed) has nothing left to reopen.
        this.drafts.clear(connection.id, sessionId);
        connection.removeLocalSession(sessionId);
        // The list is stale; refresh it alongside the error.
        void connection.refresh();
        // Not-found is the agent's word — but a message match that can
        // misfire on a session the agent still has: no delete on its say-so.
        return;
      }
      fail('Could not open the session', describeError(err));
    }
  }

  /**
   * Create a session and return its id. A v2 session can hand its initial
   * state and live updates to the first view on this connection.
   */
  async startNew(connId: string, cwd: string): Promise<string | null> {
    this.openError.set(null);
    const connection = this.connections.get(connId);
    if (!connection) return null;
    try {
      await connection.ensureReady();
    } catch (err) {
      this.openError.set({ title: 'Could not connect', detail: describeError(err) });
      return null;
    }
    const api = connection.sessionApi();
    if (!api) return null;
    try {
      const result = await api.create({ cwd });
      if (!result.sessionId) throw new Error('The agent returned no session id');
      this.locallyCreated.add(result.sessionId);
      this.newSessionHandoff?.unsubscribe();
      this.newSessionHandoff = undefined;
      let handoff: NewSessionHandoff | undefined;
      let recordConfig: ((options: ConfigOption[]) => void) | undefined;
      if (connection.capabilities()?.protocolVersion === 2 && connection.sessionApi() === api) {
        const activity = connection.activityOf(result.sessionId);
        const events: SessionEvent[] = [
          {
            t: 'activity',
            state: activity?.state ?? 'idle',
            stopReason: activity?.stopReason,
            background: activity?.background,
          },
          { t: 'config', options: result.configOptions ?? [] },
          { t: 'commands', commands: result.commands ?? [] },
        ];
        const recordEvent = (event: SessionEvent) => {
          if (events.length < MAX_CREATION_EVENTS) events.push(event);
        };
        const unsubscribe = connection.onCreatedSessionEvent(result.sessionId, recordEvent);
        handoff = {
          connection,
          api,
          sessionId: result.sessionId,
          cwd: cwd.trim(),
          events,
          unsubscribe,
          ready: false,
        };
        this.newSessionHandoff = handoff;
        recordConfig = (options) => recordEvent({ t: 'config', options });
      }
      connection.addLocalSession({
        sessionId: result.sessionId,
        cwd,
        title: null,
        updatedAt: new Date().toISOString(),
      });
      // The create response says what the agent offers, so the remembered
      // model is applied before the caller navigates: the session is born
      // on it, not switched to it.
      await this.applyRememberedModels(
        connection,
        api,
        result.sessionId,
        result.configOptions ?? [],
        recordConfig,
      );
      if (handoff) handoff.ready = true;
      return result.sessionId;
    } catch (err) {
      this.openError.set({
        title: 'Could not create the session',
        detail: describeCreateError(err),
      });
      return null;
    }
  }

  /**
   * The connection's recent model picks for one option, as value ids, newest
   * first. The config bar heads its model picker with them
   * (`ConfigBar.recentItems`); the ids render against the option's own
   * offered values, so a pick the agent has retired shows nowhere.
   */
  recentModelValues(configId: string): string[] {
    const open = this.current();
    if (!open) return [];
    return this.connections
      .cachedRecentModels(open.connection.id)
      .filter((pick) => pick.configId === configId)
      .map((pick) => pick.value);
  }

  /**
   * A confirmed pick of a model-category option is the connection's new
   * default. The agent's answer wins when it adjusted the value; an answer
   * that lists the options but not this one records nothing — the pick did
   * not take. `applyRememberedModels` consumes the list.
   */
  private rememberModelPick(
    open: OpenSession,
    option: ConfigOption,
    value: string | boolean,
    confirmed: ConfigOption[] | undefined,
  ): void {
    if (option.category !== 'model') return;
    const applied = confirmed?.find((o) => o.configId === option.configId)?.currentValue;
    const pick = typeof applied === 'string' ? applied : confirmed ? null : value;
    if (typeof pick === 'string') {
      this.connections.persistModelPick(open.connection.id, option.configId, pick);
    }
  }

  /**
   * Start a new session on the model the user last picked on this
   * connection: the newest pick the create response still offers is sent
   * with the same `session/set_config_option` the config bar sends. Picks
   * the response proves dead — the option is gone, or the value no longer
   * listed — are dropped from the list, which stays what the picker can
   * still use. An
   * agent that refuses a pick leaves the session on its default and the
   * list alone: the picker hides what the agent does not offer anyway. An
   * option that lists no values proves nothing either way: its picks stay
   * but are never sent, because only a listed value is verifiably pickable.
   * v1's synthesised `mode` option is category `mode`, so it is never
   * touched.
   */
  private async applyRememberedModels(
    connection: ConnectionRuntime,
    api: SessionApi,
    sessionId: string,
    options: ConfigOption[],
    recordConfig?: (options: ConfigOption[]) => void,
  ): Promise<void> {
    const picks = this.connections.cachedRecentModels(connection.id);
    if (picks.length === 0) return;
    const models = options.filter((o) => o.category === 'model');
    if (models.length === 0) return;
    const alive = picks.filter((pick) => {
      const option = models.find((o) => o.configId === pick.configId);
      if (!option) return false;
      return offeredValues(option)?.has(pick.value) ?? true;
    });
    if (alive.length !== picks.length) this.connections.persistRecentModels(connection.id, alive);
    for (const option of models) {
      const pick = alive.find((p) => p.configId === option.configId);
      if (!pick || option.currentValue === pick.value) continue;
      if (offeredValues(option)?.has(pick.value) !== true) continue;
      try {
        const result = await api.setConfigOption(sessionId, option.configId, pick.value);
        if (result.configOptions) recordConfig?.(result.configOptions);
      } catch {
        // The agent refused the remembered model: the session keeps the
        // agent's default. The pick stays for the picker, which shows only
        // what the agent offers.
      }
    }
  }

  /**
   * Re-open the current session — its open failed (`openFailed`), or the
   * error pane would not be showing a Retry.
   */
  async retryOpen(): Promise<void> {
    const open = this.current();
    if (open?.model.replayed()) {
      if (open.connection.status() === 'ready') {
        open.model.markDisconnected();
        await this.openWithCwd(open.connection, open.sessionId, open.cwd, open);
      } else {
        this.openError.set(null);
        open.model.markDisconnected();
        open.connection.reconnect();
      }
    } else if (open) {
      await this.open(open.connection.id, open.sessionId, open.cwd);
    }
  }

  /**
   * A delete action removed the session on the agent: apply what follows
   * from that. The draft is cleared — its session was the only place it had
   * to come back to — and when the session is the open one, the tab's view
   * of it is dropped: `release` spares it the empty-session delete (the
   * agent no longer has it, and the `ask` preference would ask about
   * deleting it twice), so opening its URL again reports the session not
   * found instead of showing the stale model. The route is the caller's to
   * fix: the store owns no routes.
   */
  deletedOnAgent(connectionId: string, sessionId: string): void {
    this.deletedSessionIds.add(sessionId);
    this.drafts.clear(connectionId, sessionId);
    const open = this.current();
    if (open?.sessionId !== sessionId) return;
    this.release();
    open.connection.dropHeldRequests(sessionId);
  }

  /**
   * Release the current session: drop the tab's view of it, leaving the
   * session itself running on the agent. Per ACP, `session/close` stops the
   * session's ongoing and background work, so nothing navigational sends it;
   * a session stopped on purpose is stopped by the user (`cancel`). The agent
   * is still waiting on any request the view was showing, so the connection
   * holds them for the next view that opens the session. The one delete
   * release sends is leave-cleanup: an unlaunched session this tab created
   * whose emptiness is attested (`cleanup` — set where the agent answered
   * a replay with nothing, or from this tab's own record of a session it
   * never loaded), that this tab never prompted, whose model still shows
   * nothing, and that holds no draft for this browser — per the
   * `deleteEmptySessions` preference, where the agent can delete.
   * Anything else is the user's to delete explicitly: an open that knows
   * nothing about the session never reads as an empty one. A
   * session this tab deleted on the agent (`deletedOnAgent`) is spared the
   * delete: the agent no longer has it. Failures are ignored: release is
   * best effort.
   */
  release(): void {
    const open = this.current();
    if (!open) return;
    this.sendError.set(null);
    const subscribed = this.reopening ?? open;
    this.reopening = null;
    subscribed.unsubscribe?.();
    subscribed.unsubscribe = undefined;
    open.connection.holdRequests(subscribed.model.pending());
    // A subagent child belongs to its parent's tree on the agent: deleting it
    // is not the client's to do.
    if (open.connection.subagents.associations().has(open.sessionId)) {
      this.current.set(null);
      return;
    }
    const api = open.connection.sessionApi();
    // One positive fact — the emptiness was attested where it could be —
    // and three checks that nothing has happened since: no prompt from
    // here, nothing shown, no words waiting (the draft's place to come
    // back to is the session itself).
    const empty =
      open.cleanup &&
      !open.prompted &&
      open.model.entityCount() === 0 &&
      !this.drafts.hasDraft(open.connection.id, open.sessionId);
    const mode = this.persistence.prefs().deleteEmptySessions;
    const canDelete = open.connection.capabilities()?.session.delete === true;
    const deletedHere = this.deletedSessionIds.delete(open.sessionId);
    const shouldDelete =
      empty &&
      canDelete &&
      !deletedHere &&
      (mode === 'always' || (mode === 'ask' && confirm('Delete this empty session?')));
    if (api && shouldDelete) {
      // Recorded like `deletedOnAgent`'s: a superseded open of the same
      // session — released before this delete landed — must not send another.
      this.deletedSessionIds.add(open.sessionId);
      console.warn(
        `[session] leave deleted the empty session ${open.sessionId} (created here, never prompted)`,
      );
      void api
        .remove(open.sessionId)
        .then(() => {
          open.connection.removeLocalSession(open.sessionId);
          open.connection.dropHeldRequests(open.sessionId);
        })
        .catch(() => undefined);
    }
    this.current.set(null);
  }

  // -- interaction ------------------------------------------------------------

  /**
   * Send a prompt. False when it was refused and left no trace in the
   * transcript, so the caller can give the text back to the user; true when it
   * was accepted, or may have been (a connection lost mid-send).
   */
  async prompt(content: ContentBlock[]): Promise<boolean> {
    const open = this.current();
    const api = open?.connection.sessionApi();
    if (!open || !api || open.model.phase() !== 'ready') return false;
    if (open.connection.subagents.associations().has(open.sessionId)) {
      // A child takes its work from its parent; prompting it is not permitted.
      this.sendError.set('This is a subagent session — send instructions through its parent.');
      return false;
    }
    this.sendError.set(null);
    this.suspectedBusy.set(false);
    // `unknown` is "cannot tell", not "working": blocking on it would
    // disable the composer forever against an agent that never reports (a v1
    // session re-attached mid-turn). A prompt sent into work the client
    // cannot see is answered by the agent — queued or refused — which is
    // recoverable in a way an eternally disabled composer is not.
    const busy =
      open.model.state().activity === 'running' ||
      open.model.state().activity === 'requires_action';
    const caps = open.connection.capabilities();
    const queued = busy && (caps?.queuedPrompts ?? false);
    if (busy && !queued) {
      this.sendError.set('This agent cannot receive a prompt while it is working.');
      return false;
    }
    open.prompted = true;
    const localId = open.model.insertLocalUserMessage(content);
    if (queued) open.model.setQueued(localId, true);
    open.pendingLocalIds.push(localId);
    try {
      const result = await api.prompt(open.sessionId, content);
      // The response acknowledges this prompt's own message. An echo may have
      // acknowledged it first (see `handleUserEcho`); then nothing is left.
      if (open.pendingLocalIds.includes(localId)) {
        open.pendingLocalIds.splice(open.pendingLocalIds.indexOf(localId), 1);
        if (result.messageId) {
          open.model.reconcileLocalMessage(localId, result.messageId);
        } else if (result.stopReason !== undefined) {
          // v1: the turn ended; the agent may echo the message, replacing the
          // local copy. If not, the local message stands.
          open.model.setQueued(localId, false);
        }
      }
      return true;
    } catch (err) {
      const awaitingAcknowledgment = open.pendingLocalIds.includes(localId);
      if (awaitingAcknowledgment) {
        open.pendingLocalIds.splice(open.pendingLocalIds.indexOf(localId), 1);
      }
      open.model.setQueued(localId, false);
      if (isConnectionLost(err)) {
        // The agent may have received it: the local message stands.
        if (awaitingAcknowledgment) open.model.markPromptUnconfirmed(localId);
        return true;
      }
      open.model.discardLocalMessage(localId);
      if (this.current() !== open) return false;
      this.sendError.set(describeError(err));
      // An agent that takes no prompts during work, refusing one while no
      // work is visible here, is most likely busy with something this tab
      // cannot see; Stop is the way to find out.
      if (!caps?.queuedPrompts) this.suspectedBusy.set(true);
      return false;
    }
  }

  cancel(): void {
    const open = this.current();
    const api = open?.connection.sessionApi();
    if (!open || !api || open.model.phase() !== 'ready') return;
    // For a child, `session/cancel` needs the child's own `cancel` capability.
    const assoc = open.connection.subagents.associations().get(open.sessionId);
    if (assoc && !assoc.cancel) return;
    api.cancel(open.sessionId);
    // Work this client only inferred has no end it can observe, so there is
    // nothing to wait for: the connection releases it to `unknown`.
    if (!assoc && open.connection.releaseInferredRunning(open.sessionId)) return;
    this.suspectedBusy.set(false);
    this.stopping.set(true);
    // "Stopping…" clears when the agent reports idle (state update on v2,
    // prompt response on v1) — handled in the event subscription. Work this
    // tab cannot see reports no end, so there the wait is bounded: the next
    // send shows whether the cancel took.
    const activity = open.model.state().activity;
    if (!assoc && activity !== 'running' && activity !== 'requires_action') {
      clearTimeout(this.stopGrace);
      this.stopGrace = setTimeout(() => this.stopping.set(false), STOP_GRACE_MS);
    }
  }

  /** Set a config option; the response carries the complete list. */
  async setOption(option: ConfigOption, value: string | boolean): Promise<void> {
    const open = this.current();
    const api = open?.connection.sessionApi();
    if (!open || !api || open.model.phase() !== 'ready') return;
    // A child's configuration is reported for display only.
    if (open.connection.subagents.associations().has(open.sessionId)) {
      this.sendError.set('This is a subagent session — its parent sets its configuration.');
      return;
    }
    this.pendingOption.set(option.configId);
    try {
      const result = await api.setConfigOption(open.sessionId, option.configId, value);
      // The agent may have adjusted other options or even the requested
      // value: the UI replaces its whole list with the response.
      if (result.configOptions) {
        open.model.apply({ t: 'config', options: result.configOptions });
      } else {
        // Optimistically apply until the next config_option_update arrives.
        const optimistic = open.model
          .state()
          .config.map((o) => (o.configId === option.configId ? { ...o, currentValue: value } : o));
        open.model.apply({ t: 'config', options: optimistic });
      }
      this.rememberModelPick(open, option, value, result.configOptions);
    } catch (err) {
      // Nothing was applied yet, so the shown value is still the agent's.
      if (this.current() === open && !isConnectionLost(err)) this.sendError.set(describeError(err));
    } finally {
      this.pendingOption.set(null);
    }
  }

  /**
   * Rename the open session: `session/set_title`, then display the title the
   * agent persisted, which may differ from the one typed. Callers do not send
   * an empty title: ACP has no way to clear one.
   */
  async rename(title: string): Promise<void> {
    const open = this.current();
    const api = open?.connection.sessionApi();
    if (!open || !api || open.model.phase() !== 'ready') return;
    // The parent labels its children.
    if (open.connection.subagents.associations().has(open.sessionId)) {
      this.renameError.set('This is a subagent session — its parent names it.');
      return;
    }
    this.renaming.set(true);
    this.renameError.set(null);
    try {
      const result = await api.setTitle(open.sessionId, title);
      const stored = result.title !== undefined ? result.title : title;
      open.model.apply({ t: 'info', title: stored });
      open.connection.applySessionTitle(open.sessionId, stored);
    } catch (err) {
      // Nothing was applied optimistically; the title stays as reported.
      this.renameError.set(describeError(err));
    } finally {
      this.renaming.set(false);
    }
  }

  /**
   * Fork the open session: copy its history into a new session, at the
   * position `cursorId` names when given — a cursor this session announced
   * that advertises `fork` — or at a point of the agent's choosing without
   * one. Returns the new session's id for the caller to navigate to; the
   * store owns no routes. Null when the agent cannot fork, refuses, or the
   * socket fails it, with the failure in `forkError`. A subagent child is
   * never forked: its parent owns its history.
   *
   * The fork is recorded as this tab's own creation, so leaving it before
   * its first prompt can clean it up like any unlaunched session; a replayed
   * fork is never empty, so a copy with history is spared by the same check.
   */
  async fork(cursorId?: string): Promise<string | null> {
    const open = this.current();
    const api = open?.connection.sessionApi();
    const caps = open?.connection.capabilities();
    if (!open || !api || open.model.phase() !== 'ready') return null;
    if (!caps?.session.fork || this.forking()) return null;
    if (open.connection.subagents.associations().has(open.sessionId)) {
      this.forkError.set('This is a subagent session — its parent owns its history.');
      return null;
    }
    this.forkError.set(null);
    this.forking.set(true);
    try {
      const result = await api.fork({ sessionId: open.sessionId, cursorId, cwd: open.cwd });
      if (!result.sessionId) throw new Error('The agent returned no session id');
      this.locallyCreated.add(result.sessionId);
      open.connection.addLocalSession({
        sessionId: result.sessionId,
        cwd: open.cwd,
        title: null,
        updatedAt: new Date().toISOString(),
      });
      return result.sessionId;
    } catch (err) {
      this.forkError.set(describeError(err));
      return null;
    } finally {
      this.forking.set(false);
    }
  }

  /**
   * The edit-a-message fork: copy the session up to just before a user
   * message, then seed the new session's draft with the message's text, so
   * the composer opens ready for the replacement. The draft is this
   * browser's (`DraftStore`); the agent holds nothing of it.
   */
  async forkForEdit(cursorId: string, text: string): Promise<string | null> {
    const open = this.current();
    if (!open) return null;
    const connId = open.connection.id;
    const newId = await this.fork(cursorId);
    if (newId) this.drafts.set(connId, newId, text);
    return newId;
  }

  respondPermission(request: PendingRequest, outcome: PermissionOutcome): void {
    if (request.kind !== 'permission') return;
    request.respond(outcome);
    const open = this.current();
    open?.model.removePending(request.requestId);
  }

  /**
   * Answer an elicitation. `lines` is the answer's record for the timeline,
   * built by the form as it builds the response (the questions next to what
   * was chosen): null when the answer records nothing (URL mode's "Done"),
   * empty when nothing was answered. See
   * `docs/decisions/answered-requests.md`.
   */
  respondElicitation(
    request: PendingRequest,
    action:
      | { action: 'accept'; content: Record<string, unknown> }
      | { action: 'decline' }
      | { action: 'cancel' },
    lines: AnswerLine[] | null,
  ): void {
    if (request.kind !== 'elicitation') return;
    request.respond(action);
    const open = this.current();
    open?.model.removePending(request.requestId);
    if (open && lines !== null && lines.length > 0) {
      open.model.insertAnswer({
        kind: 'answer',
        id: String(request.requestId),
        title: request.message,
        lines,
      });
    }
  }

  // -- wiring -----------------------------------------------------------------

  /**
   * Re-attach the requests the agent is holding for this session — ones that
   * arrived while no view showed it, and ones an earlier view handed back.
   * Their cards show again, and answering one works from wherever the card
   * sits: the request object is the one the agent is waiting on.
   */
  private reattachHeld(open: OpenSession): void {
    for (const request of open.connection.takeHeldRequests(open.sessionId)) {
      open.model.addPending(request);
    }
  }

  /**
   * Wires an open session to its connection. `reopen` runs after a reconnect:
   * an ordinary session loads again and gets a new model; an announced child
   * has nothing to re-request.
   */
  private attach(open: OpenSession, reopen: () => void): () => void {
    const unsubClosed = open.connection.onClosed(() => {
      // The model also marks what it believed was running as unconfirmed.
      open.model.markDisconnected();
      if (this.reopening === open) this.current()?.model.markDisconnected();
      this.stopping.set(false);
      this.suspectedBusy.set(false);
      clearTimeout(this.stopGrace);
    });
    const unsubReconnected = open.connection.onReconnected(() => {
      reopen();
    });
    const unsubSession = open.connection.subscribeSession(open.sessionId, {
      onEvent: (tagged: TaggedSessionEvent) => this.applySessionEvent(open, tagged.event),
      onRequest: (request) => open.model.addPending(request),
      onRequestCancelled: (requestId) => {
        open.model.removePending(requestId);
        open.model.dismissedNotes.update((notes) => [...notes, 'The agent withdrew a request.']);
      },
      onElicitationComplete: (elicitationId) => {
        const pending = open.model
          .pending()
          .filter((r) => r.kind === 'elicitation' && r.elicitationId === elicitationId);
        for (const r of pending) open.model.removePending(r.requestId);
        if (pending.length > 0) {
          open.model.dismissedNotes.update((notes) => [...notes, 'Elicitation completed.']);
        }
      },
    });
    return () => {
      unsubSession();
      unsubClosed();
      unsubReconnected();
    };
  }

  private applySessionEvent(open: OpenSession, event: SessionEvent): void {
    this.handleUserEcho(open, event);
    open.model.apply(event);
    if (event.t === 'usage') this.cacheUsage(open, event);
    if (event.t === 'activity' && (event.state === 'idle' || event.state === 'unknown')) {
      this.stopping.set(false);
    }
    if (
      event.t === 'activity' &&
      (event.state === 'running' || event.state === 'requires_action')
    ) {
      this.suspectedBusy.set(false);
    }
  }

  /**
   * Record a usage report in the shared cache. A report without a cost keeps
   * the previous one's — the same carry the reducer applies — so the cache
   * always holds what the header showed. Reads the event, not the model's
   * state, because while events are replay-buffered `state()` is not the
   * merged value yet.
   */
  private cacheUsage(open: OpenSession, event: Extract<SessionEvent, { t: 'usage' }>): void {
    const previous = this.connections.cachedUsage(open.connection.id, open.sessionId);
    this.connections.persistUsage(open.connection.id, open.sessionId, {
      used: event.used,
      size: event.size,
      cost: event.cost !== undefined ? event.cost : (previous?.cost ?? null),
      at: event.at ?? previous?.at ?? new Date().toISOString(),
    });
  }

  /**
   * Agents may echo a sent user message back as an ordinary event: the echo
   * replaces the local message it acknowledges instead of adding a second
   * one. Acknowledgements arrive in the order the prompts were sent, so the
   * echo pairs with the oldest local message still waiting for one — a queued
   * prompt can leave several. Other local messages never mean "the agent has
   * moved on", so the walk skips them.
   */
  private handleUserEcho(
    open: OpenSession,
    event: import('../acp/model/types').SessionEvent,
  ): void {
    if (event.t !== 'message' || event.role !== 'user') return;
    if (event.id.startsWith('local-')) return;
    const localId = open.pendingLocalIds[0];
    if (!localId) return;
    const localKey = `message:user:${localId}`;
    const keys = open.model.timeline();
    for (let i = keys.length - 1; i >= 0; i--) {
      const key = keys[i];
      if (key.startsWith('notice:')) continue; // live-only noise
      if (key === localKey) {
        // The echo acknowledges the pending local message: it takes the
        // echo's id instead of adding a second message.
        open.pendingLocalIds.shift();
        open.model.reconcileLocalMessage(localId, event.id);
        return;
      }
      if (key.startsWith('message:user:local-')) {
        // Another local message of ours, not the agent responding.
        continue;
      }
      // Anything else newer means the agent already responded: the echo
      // belongs to history as its own message.
      return;
    }
  }
}

function describeError(err: unknown): string {
  if (!(err instanceof RpcError)) return err instanceof Error ? err.message : String(err);
  const summary = `${err.message} (code ${err.code})`;
  const detail = rpcErrorDetail(err);
  return detail && detail !== err.message ? `${summary} — ${detail}` : summary;
}

function describeCreateError(err: unknown): string {
  if (!(err instanceof RpcError)) return describeError(err);
  const title = `${err.code} ${err.message}`;
  const detail = rpcErrorDetail(err);
  return detail ? `${title} — ${detail}` : title;
}

function isConnectionLost(err: unknown): boolean {
  return err instanceof RpcError && err.fatal;
}

function isSessionNotFound(err: unknown): boolean {
  return err instanceof RpcError && (err.code === -32002 || /not found/i.test(err.message));
}

/** The option's offered value ids, or null when the agent lists none. */
function offeredValues(option: ConfigOption): Set<string> | null {
  const list = option.options;
  if (!list || list.length === 0) return null;
  if ('groupId' in list[0]) {
    const groups = list as { options: { value: string }[] }[];
    return new Set(groups.flatMap((group) => group.options.map((o) => o.value)));
  }
  const values = list as { value: string }[];
  return new Set(values.map((o) => o.value));
}
