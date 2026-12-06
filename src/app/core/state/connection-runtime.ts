/**
 * One connection at runtime: `ConnectionRuntime` is its socket, status and
 * session list. `ConnectionService` creates and disposes one per configured
 * connection, in line with the shared document, and is the only writer of what
 * persists, which the runtime reaches through `ConnectionHost`.
 */
import { computed, signal, type Signal } from '@angular/core';
import type {
  AuthMethod,
  PendingRequest,
  SessionSummary,
  TaggedSessionEvent,
} from '../acp/model/types';
import type { AgentAdapter, SessionApi } from '../acp/protocol/agent';
import type { JsonRpcId } from '../acp/transport/wire';
import { RpcError } from '../acp/transport/wire';
import { negotiate, MissingSessionListError } from '../acp/protocol/negotiate';
import {
  certificateTrustUrl,
  transportOpener,
  TicketError,
  type TicketCredentials,
  type TicketFailure,
} from '../acp/transport/acp-demux-transport';
import { buildProjectIndex, normalizeCwd, projectKey, type Project } from './project-index';
import { SubagentRegistry } from './subagent-registry';
import type { PersistedConnection, PersistedSubagent } from '../persistence/local-storage';

/** What a runtime needs from its owner: the persisted state it reads and writes. */
export interface ConnectionHost {
  cachedSubagents(connectionId: string): PersistedSubagent[];
  persistSubagents(connectionId: string, list: PersistedSubagent[]): void;
  isConnectionExpanded(connectionId: string): boolean;
  setRailConnectionExpanded(connectionId: string, expanded: boolean): void;
  isProjectExpanded(connectionId: string, cwd: string): boolean;
  setProjectExpanded(connectionId: string, cwd: string, expanded: boolean): void;
  /** Writes the config; false when the connection was removed elsewhere. */
  updateConnection(config: PersistedConnection): boolean;
  /** The acp-demux credentials a connect presents; null for a plain socket. */
  effectiveCredentials(config: PersistedConnection): TicketCredentials | null;
}

/**
 * Where a connection is in its lifecycle:
 *
 * - `disabled`: switched off in its config; it never connects.
 * - `idle`: configured but not connected. A connection leaves `idle` when
 *   auto-connect is on and the app loads, a rail row expands, or a session is
 *   opened.
 * - `connecting` then `initializing`: set back to back, before protocol
 *   negotiation starts.
 * - `ready`: negotiated; `capabilities` and `sessionApi` are available.
 * - `reconnecting`: the socket dropped; waiting out the backoff, with the open
 *   session `disconnected`.
 * - `error`: a connect attempt failed (`errorText` says why), the agent cannot
 *   list sessions, or the retries ran out. A failed attempt during a reconnect
 *   also reads `error` while the retries continue.
 * - `auth-required`: a connect failed with a message mentioning authentication
 *   after the agent had advertised auth methods.
 *
 * Reconnect waits 1 s, doubling to a 30 s cap, each wait jittered by +-25%.
 * The ninth consecutive failure stops with `error` until the user presses
 * Reconnect. A successful connect or `reconnect()` resets the count.
 */
export type ConnectionStatus =
  | 'disabled'
  | 'idle'
  | 'connecting'
  | 'initializing'
  | 'ready'
  | 'auth-required'
  | 'error'
  | 'reconnecting';

export interface SessionSubscription {
  onEvent: (event: TaggedSessionEvent) => void;
  onRequest: (request: PendingRequest) => void;
  onRequestCancelled: (requestId: JsonRpcId) => void;
  onElicitationComplete: (elicitationId: string) => void;
}

const BACKOFF_BASE_MS = 1000;
const BACKOFF_CAP_MS = 30_000;
const MAX_CONSECUTIVE_FAILURES = 8;

/**
 * One configured connection: its socket and negotiated adapter (while
 * connected), status, and paged session list. The rail and the session view
 * share it.
 *
 * The session list is the agent's, fetched in pages and never persisted.
 * `refresh` loads the first unfiltered page, which discovers projects and the
 * newest sessions across all of them. Expanding a project loads its
 * `cwd`-filtered first page (`loadProjectSessions`), merged in so a short or
 * empty page can never blank a project out. "Show older" continues from a
 * cursor, per project or for the whole list. A session created or opened in
 * this tab stays listed even if the agent omits it, since some agents do not
 * list sessions without messages. The list is refreshed when a rail row opens,
 * on window focus (for ready, expanded connections), on request, and after a
 * session turns out not to exist. A `session_info_update` updates the listed
 * title and time.
 *
 * A released session keeps running on the agent, so its requests must keep a
 * home: requests that arrive while no view subscribes the session, and the
 * ones a discarded view was still showing, are held here until a view opens
 * the session and takes them back. The agent is blocked on each one the whole
 * time; it can also withdraw one, which prunes it here.
 */
export class ConnectionRuntime {
  readonly id: string;
  readonly status = signal<ConnectionStatus>('idle');
  readonly errorText = signal<string | null>(null);
  readonly agentInfo = signal<{ name: string; title?: string; version?: string } | null>(null);
  readonly authMethods = signal<AuthMethod[] | null>(null);
  readonly sessions = signal<SessionSummary[]>([]);
  /** Subagent children of this connection's sessions (see `SubagentRegistry`). */
  readonly subagents: SubagentRegistry;
  readonly listing = signal(false);
  readonly expanded = signal(false);
  /**
   * The failure of the last ticket exchange, when the connection attempted
   * one (an acp-demux backend with a key) and it did not succeed. Cleared
   * on success and teardown; read by `certificateTrustLink`.
   */
  readonly ticketFailure = signal<TicketFailure | null>(null);

  private configInternal: PersistedConnection;
  /** The current persisted config; kept fresh by `applyConfig`. */
  get config(): PersistedConnection {
    return this.configInternal;
  }

  /**
   * The live adapter. A signal so that `capabilities` and `sessionApi` track
   * it: a session can be opened while the first connect is still in flight.
   */
  private readonly adapterInternal = signal<AgentAdapter | null>(null);
  private readyPromise: Promise<AgentAdapter> | null = null;
  private backoffTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveFailures = 0;
  private unfilteredCursor: string | null = null;
  private readonly projectCursors = new Map<string, string | null>();
  private readonly localSessions = new Map<string, SessionSummary>();
  private readonly sessionSubs = new Map<string, SessionSubscription>();
  /**
   * Requests the agent is waiting on, per session, for views that are not
   * showing them: ones that arrived with no subscriber, and ones a discarded
   * view handed back. Cleared with the adapter: the peer died, so the asks
   * fail on the agent's side without an answer from here.
   */
  private readonly heldRequests = new Map<string, PendingRequest[]>();
  private readonly reconnectedCbs: (() => void)[] = [];
  /** Set once the first `connect()` completes; later connects are reconnects. */
  private hasConnectedOnce = false;
  private readonly closedCbs: (() => void)[] = [];
  private disposed = false;

  constructor(
    private readonly service: ConnectionHost,
    config: PersistedConnection,
  ) {
    this.id = config.id;
    this.configInternal = config;
    this.subagents = new SubagentRegistry({
      cached: this.service.cachedSubagents(config.id),
      listedCwd: (sessionId) => this.sessions().find((s) => s.sessionId === sessionId)?.cwd ?? null,
      persist: (list) => this.service.persistSubagents(config.id, list),
    });
    if (!config.enabled) this.status.set('disabled');
    // Restoring persisted expansion sets the signal directly, so it never
    // connects anything; auto-connect or a user expansion does that.
    else if (this.service.isConnectionExpanded(this.id)) this.expanded.set(true);
  }

  // -- reactive views -------------------------------------------------------

  readonly capabilities = computed(() => this.adapterInternal()?.capabilities ?? null);
  /**
   * The `open the server's page` link, offered in the rail's error pane when
   * the last failure may be a certificate this browser has not accepted yet.
   * Nothing detects the certificate: a failed exchange to a wss:// server is
   * indistinguishable from an unreachable one, so the link is the remedy a
   * user can try, not a diagnosis. A wss:// connection only, so a plain
   * ws:// endpoint never shows it; null every other way.
   */
  readonly certificateTrustLink = computed(() =>
    this.ticketFailure() === 'unreachable' ? certificateTrustUrl(this.config.url) : null,
  );
  readonly projects: Signal<Project[]> = computed(() =>
    buildProjectIndex(this.id, this.sessions(), this.subagents.associations()),
  );
  readonly version = computed(() => this.adapterInternal()?.version ?? null);

  readonly sessionApi = computed<SessionApi | null>(
    () => this.adapterInternal()?.sessionApi ?? null,
  );

  get adapter(): AgentAdapter | null {
    return this.adapterInternal();
  }

  onReconnected(cb: () => void): () => void {
    this.reconnectedCbs.push(cb);
    return () => {
      const i = this.reconnectedCbs.indexOf(cb);
      if (i >= 0) this.reconnectedCbs.splice(i, 1);
    };
  }

  onClosed(cb: () => void): () => void {
    this.closedCbs.push(cb);
    return () => {
      const i = this.closedCbs.indexOf(cb);
      if (i >= 0) this.closedCbs.splice(i, 1);
    };
  }

  // -- lifecycle ------------------------------------------------------------

  /**
   * Take a config the service wrote — this tab or another — and follow its
   * lifecycle: a disabled connection shows its row instead of connecting, a
   * re-enabled one goes back to idle and connects at once if its rail row is
   * open. A changed URL reaches the next connect.
   */
  applyConfig(config: PersistedConnection): void {
    this.configInternal = config;
    if (config.enabled === false) {
      this.status.set('disabled');
      this.teardownAdapter();
    } else if (this.status() === 'disabled') {
      this.status.set('idle');
      if (this.expanded()) {
        void this.ensureReady()
          .then(() => this.refresh())
          .catch(() => {});
      }
    }
  }

  setEnabled(enabled: boolean): void {
    // The write can conflict when another tab removed the connection: then
    // this runtime is on its way out, and the document's next change here
    // disposes it.
    void this.service.updateConnection({ ...this.config, enabled });
  }

  setExpanded(expanded: boolean): void {
    this.expanded.set(expanded);
    this.service.setRailConnectionExpanded(this.id, expanded);
    // A disabled connection shows its row instead of connecting.
    if (expanded && this.status() !== 'disabled') {
      void this.ensureReady()
        .then(() => this.refresh())
        .catch(() => {});
    }
  }

  /** Connect (lazily) and initialize; idempotent. */
  async ensureReady(): Promise<AgentAdapter> {
    if (this.disposed) throw new Error('Connection removed');
    const currentAdapter = this.adapterInternal();
    if (this.status() === 'ready' && currentAdapter) return currentAdapter;
    if (this.readyPromise) return this.readyPromise;
    if (this.backoffTimer) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    this.readyPromise = this.connect();
    try {
      return await this.readyPromise;
    } finally {
      this.readyPromise = null;
    }
  }

  private async connect(): Promise<AgentAdapter> {
    const url = this.config.url;
    this.status.set('connecting');
    try {
      // The opener fetches a fresh ticket per socket (single-use as they
      // are), including for each of a negotiation's retries, and is the
      // plain socket whenever there are no credentials.
      const openTransport = transportOpener(url, this.service.effectiveCredentials(this.config));
      this.status.set('initializing');
      const { adapter } = await negotiate(openTransport, (peer) => {
        void peer;
      });
      if (this.disposed) {
        adapter.dispose();
        throw new Error('Connection removed');
      }
      this.adapterInternal.set(adapter);
      this.consecutiveFailures = 0;
      this.agentInfo.set(adapter.agentInfo);
      this.authMethods.set(adapter.authMethods);
      this.status.set('ready');
      this.errorText.set(null);
      this.ticketFailure.set(null);
      this.wireAdapter(adapter);
      // `onReconnected` callbacks mean the socket dropped and came back, so
      // they do not fire on the first connect: a session opened while it is in
      // flight has registered one already. They iterate a snapshot because
      // each reopen registers a new callback.
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      if (isReconnect) for (const cb of [...this.reconnectedCbs]) cb();
      return adapter;
    } catch (err) {
      if (this.disposed) throw err;
      this.teardownAdapter();
      this.ticketFailure.set(err instanceof TicketError ? err.failure : null);
      if (err instanceof MissingSessionListError) {
        this.status.set('error');
        this.errorText.set(err.message);
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      if (/auth/i.test(message) && this.authMethods() && this.authMethods()!.length > 0) {
        this.status.set('auth-required');
        this.errorText.set(message);
        throw err;
      }
      this.status.set('error');
      this.errorText.set(message);
      throw err;
    }
  }

  private wireAdapter(adapter: AgentAdapter): void {
    adapter.onEvent((event: TaggedSessionEvent) => this.dispatchEvent(event));
    adapter.onRequest((request: PendingRequest) => this.dispatchRequest(request));
    adapter.onRequestCancelled((requestId: JsonRpcId) => {
      for (const sub of this.sessionSubs.values()) sub.onRequestCancelled(requestId);
      this.pruneHeld((request) => request.requestId === requestId);
    });
    adapter.onElicitationComplete((elicitationId: string) => {
      for (const sub of this.sessionSubs.values()) sub.onElicitationComplete(elicitationId);
      this.pruneHeld(
        (request) => request.kind === 'elicitation' && request.elicitationId === elicitationId,
      );
    });
    adapter.onClose((err: Error | null) => this.handleSocketClosed(err));
  }

  private dispatchEvent(event: TaggedSessionEvent): void {
    const sub = this.sessionSubs.get(event.sessionId);
    if (sub) sub.onEvent(event);
    if (event.event.t === 'info') this.applyInfoUpdate(event.sessionId, event.event);
    this.subagents.observe(event, sub !== undefined);
  }

  private dispatchRequest(request: PendingRequest): void {
    const sub = this.sessionSubs.get(request.sessionId);
    if (sub) {
      sub.onRequest(request);
      return;
    }
    const held = this.heldRequests.get(request.sessionId) ?? [];
    held.push(request);
    this.heldRequests.set(request.sessionId, held);
  }

  /** Keep requests a discarded view was still showing, so the next view that
   * opens the session can answer them. */
  holdRequests(requests: readonly PendingRequest[]): void {
    for (const request of requests) {
      const held = this.heldRequests.get(request.sessionId) ?? [];
      if (!held.includes(request)) held.push(request);
      this.heldRequests.set(request.sessionId, held);
    }
  }

  /**
   * Take the requests held for a session, oldest first, clearing them. The
   * view that opens the session re-attaches them to its model.
   */
  takeHeldRequests(sessionId: string): PendingRequest[] {
    const held = this.heldRequests.get(sessionId);
    this.heldRequests.delete(sessionId);
    return held ?? [];
  }

  /** Forget a session's held requests: the session is going away. */
  dropHeldRequests(sessionId: string): void {
    this.heldRequests.delete(sessionId);
  }

  private pruneHeld(matches: (request: PendingRequest) => boolean): void {
    for (const [sessionId, held] of this.heldRequests) {
      const kept = held.filter((request) => !matches(request));
      if (kept.length === held.length) continue;
      if (kept.length === 0) this.heldRequests.delete(sessionId);
      else this.heldRequests.set(sessionId, kept);
    }
  }

  private applyInfoUpdate(
    sessionId: string,
    event: { title?: string | null; updatedAt?: string | null },
  ): void {
    const current = this.sessions().find((s) => s.sessionId === sessionId);
    if (!current) return;
    const next: SessionSummary = {
      ...current,
      title: event.title !== undefined ? event.title : current.title,
      updatedAt: event.updatedAt !== undefined ? event.updatedAt : current.updatedAt,
    };
    this.sessions.update((list) => list.map((s) => (s.sessionId === sessionId ? next : s)));
  }

  private handleSocketClosed(err: Error | null): void {
    if (this.disposed) return;
    this.teardownAdapter();
    this.subagents.unconfirmAll();
    if (this.status() === 'disabled' || this.status() === 'error') return;
    this.status.set('reconnecting');
    this.errorText.set(err ? `Connection lost: ${err.message}` : 'Connection lost');
    for (const cb of this.closedCbs) cb();
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.backoffTimer) return;
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures > MAX_CONSECUTIVE_FAILURES) {
      this.status.set('error');
      this.errorText.set('Reconnect failed repeatedly; press Reconnect to retry.');
      return;
    }
    const attempt = Math.min(this.consecutiveFailures, 6);
    const base = Math.min(BACKOFF_BASE_MS * 2 ** (attempt - 1), BACKOFF_CAP_MS);
    const jittered = base * (0.75 + Math.random() * 0.5);
    this.backoffTimer = setTimeout(() => {
      this.backoffTimer = null;
      void this.ensureReady().catch(() => this.scheduleReconnect());
    }, jittered);
  }

  /**
   * Skips the wait of a pending reconnect backoff, called when the browser
   * comes back online or the tab becomes visible. It acts only while the
   * status is `reconnecting`; after a failed attempt the status reads `error`
   * until the next one, so it no longer shortens the wait.
   */
  ping(): void {
    if (this.status() === 'reconnecting' && this.backoffTimer) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
      void this.ensureReady().catch(() => this.scheduleReconnect());
    }
    if (typeof window !== 'undefined' && navigator.onLine === false) return;
  }

  reconnect(): void {
    this.consecutiveFailures = 0;
    this.teardownAdapter();
    void this.ensureReady().catch(() => this.scheduleReconnect());
  }

  private teardownAdapter(): void {
    if (this.backoffTimer) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    this.ticketFailure.set(null);
    this.subagents.clearReplays();
    this.heldRequests.clear();
    const adapter = this.adapterInternal();
    this.adapterInternal.set(null);
    if (adapter) adapter.dispose();
  }

  // -- session list -----------------------------------------------------------

  /** Coalesces concurrent `refresh()` calls: one in-flight list. */
  private refreshInFlight: Promise<void> | null = null;

  /** Reload the first unfiltered page, replacing the list (local sessions are kept). */
  refresh(): Promise<void> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const promise = this.refreshOnce().finally(() => {
      if (this.refreshInFlight === promise) this.refreshInFlight = null;
    });
    this.refreshInFlight = promise;
    return promise;
  }

  private async refreshOnce(): Promise<void> {
    const adapter = await this.ensureReady().catch(() => null);
    if (!adapter) return;
    this.listing.set(true);
    try {
      const result = await adapter.sessionApi.list();
      // The per-project cursors belong to the list being replaced; each
      // project's expand re-establishes its paging.
      this.projectCursors.clear();
      this.unfilteredCursor = result.nextCursor ?? null;
      this.sessions.set(this.mergeSessions(result.sessions));
    } catch (err) {
      if (!this.isConnectionLost(err)) this.errorText.set(this.describeError(err));
    } finally {
      this.listing.set(false);
    }
  }

  /** Coalesces concurrent per-project loads: one in-flight list per cwd. */
  private readonly projectLoads = new Map<string, Promise<void>>();

  /**
   * Fetch a project's first page with the `cwd` filter and merge it in, never
   * replacing what is known, so a short or empty page (cursor quirks, races, an
   * agent filtering differently) cannot blank the project out. The project's
   * cursor, where "Show older" continues, is recorded the first time only.
   */
  loadProjectSessions(cwd: string): Promise<void> {
    const key = normalizeCwd(cwd);
    const existing = this.projectLoads.get(key);
    if (existing) return existing;
    const promise = this.loadProjectSessionsOnce(cwd).finally(() => {
      if (this.projectLoads.get(key) === promise) this.projectLoads.delete(key);
    });
    this.projectLoads.set(key, promise);
    return promise;
  }

  private async loadProjectSessionsOnce(cwd: string): Promise<void> {
    const adapter = await this.ensureReady().catch(() => null);
    if (!adapter) return;
    this.listing.set(true);
    try {
      const key = normalizeCwd(cwd);
      const result = await adapter.sessionApi.list({ cwd });
      if (!this.projectCursors.has(key)) {
        this.projectCursors.set(key, result.nextCursor ?? null);
      }
      this.sessions.update((existing) => this.mergeSessions([...existing, ...result.sessions]));
    } catch (err) {
      if (!this.isConnectionLost(err)) this.errorText.set(this.describeError(err));
    } finally {
      this.listing.set(false);
    }
  }

  /** Project-level "Show older": fetch this project's next page and append it. */
  async loadMoreForProject(cwd: string): Promise<void> {
    const adapter = await this.ensureReady().catch(() => null);
    if (!adapter || !this.hasMoreForProject(cwd)) return;
    this.listing.set(true);
    try {
      const key = normalizeCwd(cwd);
      const cursor = this.projectCursors.get(key) ?? null;
      const result = await adapter.sessionApi.list({ cwd, cursor: cursor ?? undefined });
      this.projectCursors.set(key, result.nextCursor ?? null);
      this.sessions.update((existing) => this.mergeSessions([...existing, ...result.sessions]));
    } catch (err) {
      if (!this.isConnectionLost(err)) this.errorText.set(this.describeError(err));
    } finally {
      this.listing.set(false);
    }
  }

  hasMoreForProject(cwd: string): boolean {
    return (this.projectCursors.get(normalizeCwd(cwd)) ?? null) !== null;
  }

  hasMore(): boolean {
    return this.unfilteredCursor !== null;
  }

  /** "Show older" at the end of the connection's list. */
  async loadMore(): Promise<void> {
    const adapter = await this.ensureReady().catch(() => null);
    if (!adapter || this.unfilteredCursor === null) return;
    this.listing.set(true);
    try {
      const result = await adapter.sessionApi.list({ cursor: this.unfilteredCursor });
      this.unfilteredCursor = result.nextCursor ?? null;
      this.sessions.update((existing) => this.mergeSessions([...existing, ...result.sessions]));
    } catch (err) {
      if (!this.isConnectionLost(err)) this.errorText.set(this.describeError(err));
    } finally {
      this.listing.set(false);
    }
  }

  projectKeyOf(cwd: string): string {
    return projectKey(this.id, cwd);
  }

  isProjectExpanded(cwd: string): boolean {
    return this.service.isProjectExpanded(this.id, cwd);
  }

  setProjectExpanded(cwd: string, expanded: boolean): void {
    this.service.setProjectExpanded(this.id, cwd, expanded);
  }

  /** Keep a session created or opened in this tab listed, whatever the agent lists. */
  addLocalSession(session: SessionSummary): void {
    this.localSessions.set(session.sessionId, session);
    this.sessions.update((list) => {
      if (list.some((s) => s.sessionId === session.sessionId)) return list;
      return [...list, session];
    });
  }

  /**
   * Show a title the agent persisted through `session/set_title` in the list.
   * The agent may also broadcast it as a `session_info_update`, but nothing
   * depends on that.
   */
  applySessionTitle(sessionId: string, title: string | null): void {
    const local = this.localSessions.get(sessionId);
    if (local) this.localSessions.set(sessionId, { ...local, title });
    this.applyInfoUpdate(sessionId, { title });
  }

  removeLocalSession(sessionId: string): void {
    this.localSessions.delete(sessionId);
    this.sessions.update((list) => list.filter((s) => s.sessionId !== sessionId));
  }

  private mergeSessions(agentList: SessionSummary[]): SessionSummary[] {
    const byId = new Map<string, SessionSummary>();
    for (const s of agentList) byId.set(s.sessionId, s);
    for (const [id, s] of this.localSessions) {
      if (!byId.has(id)) byId.set(id, s);
    }
    return [...byId.values()];
  }

  private isConnectionLost(err: unknown): boolean {
    return err instanceof RpcError && err.fatal;
  }

  private describeError(err: unknown): string {
    if (err instanceof RpcError) return `${err.message} (code ${err.code})`;
    return err instanceof Error ? err.message : String(err);
  }

  // -- session subscriptions --------------------------------------------------

  subscribeSession(sessionId: string, sub: SessionSubscription): () => void {
    this.sessionSubs.set(sessionId, sub);
    return () => {
      if (this.sessionSubs.get(sessionId) === sub) this.sessionSubs.delete(sessionId);
    };
  }

  dispose(): void {
    this.disposed = true;
    this.subagents.dispose();
    this.teardownAdapter();
  }
}
