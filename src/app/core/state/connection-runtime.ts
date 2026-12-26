/**
 * One connection at runtime: `ConnectionRuntime` is its socket, status and
 * session list. `ConnectionService` creates and disposes one per configured
 * connection, in line with the shared document, and is the only writer of what
 * persists, which the runtime reaches through `ConnectionHost`.
 */
import { computed, signal, type Signal, type WritableSignal } from '@angular/core';
import type {
  ActivityState,
  AgentCapabilities,
  AuthMethod,
  BackgroundItem,
  PendingRequest,
  SessionEvent,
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
  type TicketAuth,
  type TicketFailure,
} from '../acp/transport/ticket-transport';
import { SocketOpenError } from '../acp/transport/ws-transport';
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
  isSubagentGroupExpanded(connectionId: string, parentSessionId: string): boolean;
  setSubagentGroupExpanded(connectionId: string, parentSessionId: string, expanded: boolean): void;
  /** Writes the config; false when the connection was removed elsewhere. */
  updateConnection(config: PersistedConnection): boolean;
  /** The ticket credential a connect presents; null for a plain socket. */
  effectiveAuth(config: PersistedConnection): TicketAuth | null;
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
 * - `reconnecting`: a reconnect cycle is running — begun by a socket drop or
 *   a pressed Reconnect. The status holds through the cycle's attempts and
 *   their failures (the row keeps its spinner, the open session stays
 *   `disconnected`) until one succeeds, the retries run out, or a failure a
 *   retry cannot fix ends the cycle at once: the agent demands
 *   authentication, or the ticket exchange is refused. Per-attempt statuses
 *   would flash the row through an outage, and each flip says only "it
 *   failed", which the user can act on no differently from "it is retrying".
 *   Only the user can change credentials, key or origin, so both of those
 *   end the cycle: a new attempt would present the same ones to the same
 *   server.
 * - `error`: a connect attempt outside a cycle failed (`errorText` says why),
 *   the agent cannot list sessions, a cycle's retries ran out, or the ticket
 *   exchange was refused — wrong credentials or a refused origin, neither of
 *   which a retry can change.
 * - `auth-required`: a connect failed with a message mentioning
 *   authentication after the agent had advertised auth methods. Inside a
 *   cycle this ends the cycle: retrying a demand for credentials the user
 *   must supply cannot succeed.
 *
 * Every end without a live connection — `error`, `auth-required` or
 * `disabled` — drops the session list too (`discardSessionList`), so
 * nothing a failed connection listed shows while it is retried; the next
 * successful connect fetches the list again.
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
 * How long silence may outlast the last evidence of work before an inferred
 * `running` demotes to `unknown`.
 */
const EVIDENCE_DECAY_MS = 5 * 60_000;
/**
 * The same window while the newest observed tool call was still non-terminal:
 * a tool can legitimately run quietly for a long time, so the live call buys
 * a longer leash.
 */
const TOOL_DECAY_MS = 15 * 60_000;
/**
 * How long after a user's Stop the evidence of work is ignored for that
 * session: a cancelled agent still emits a few closing updates, and reading
 * them as fresh work would put the session straight back to `running`.
 */
const CANCEL_QUIET_MS = 5_000;
/**
 * How many `session/list` pages one refresh follows. A refresh aims for the
 * whole listing — the rail derives its project nodes from listed rows, and a
 * newest-first first page can leave an older project without a single one —
 * and the cap keeps an agent whose cursor never ends from turning the
 * refresh into an endless loop. A project's own `cwd`-filtered pages
 * continue past a listing cut off here.
 */
const MAX_LIST_PAGES = 100;
/**
 * How old a completed listing may be before the next window focus refreshes
 * it. ACP has no notification for list-level changes — a session created by
 * another client becomes visible only through a new listing — so focus is a
 * refresh trigger, but focus also fires on every tab return and every click
 * back from another window; a listing younger than this window is fresh
 * enough to keep, and re-listing it would only churn.
 */
const FOCUS_REFRESH_MIN_AGE_MS = 5000;

/**
 * One configured connection: its socket and negotiated adapter (while
 * connected), status, and paged session list. The rail and the session view
 * share it.
 *
 * **The socket is a door, not a store.** Everything the agent answered
 * while the connection was ready — the handshake (protocol version,
 * capabilities, agent info, auth methods), the session list, a session's
 * activity, the subagent associations — lives here and survives a
 * disconnect, which is a status change: the door closes (`sessionApi` is
 * null; in-flight replay windows and held requests die with the socket,
 * their other end being gone) but no knowledge is destroyed.
 * `teardownAdapter` only closes the door. `discardSessionList` — the
 * policy for ends that stop trying — is the one deliberate exception.
 *
 * The session list is the agent's, fetched in pages and never persisted; what
 * it holds was reported by a connection that was ready. A connection that
 * ends without being ready drops it (`discardSessionList`), so a later
 * attempt shows nothing until it succeeds again and cannot show the last
 * connection's projects as if they were current. A reconnect cycle is the
 * exception: it keeps the list, because the connection that filled it was
 * ready until the socket dropped. Automatic reconnects keep the known rows
 * without requesting the entire list again.
 * `refresh` loads the whole unfiltered listing, every `nextCursor` page, so
 * every project is discoverable: the rail derives its nodes from listed
 * rows, and a newest-first first page can leave an older project without a
 * single one. Expanding a project loads its `cwd`-filtered first page
 * (`loadProjectSessions`), merged in so a short or empty page can never
 * blank a project out. "Show older" continues a project's listing from its
 * cursor. A session created or opened in
 * this tab keeps a fallback row while the agent has never listed it, since
 * some agents list no session without messages; the fallback retires the
 * moment the agent lists the session, so the agent's later omission ends the
 * row — a session the agent listed and no longer lists is gone. The list is
 * refreshed when a rail row opens, on window focus (for ready, expanded
 * connections, and only when the last complete listing is older than
 * `FOCUS_REFRESH_MIN_AGE_MS` — focus fires on every tab return and every
 * click back from another window, and a listing seconds old is fresh), on
 * request, and after a session turns out not to exist. A
 * `session_info_update` updates the listed title and time.
 *
 * A released session keeps running on the agent, so its requests must keep a
 * home: requests that arrive while no view subscribes the session, and the
 * ones a discarded view was still showing, are held here until a view opens
 * the session and takes them back. The agent is blocked on each one the whole
 * time; it can also withdraw one, which prunes it here.
 *
 * A session's activity is owned here too, not by the view showing it: the
 * last reported or inferred state per session, so the rail can mark a session
 * that keeps working while no view shows it, and a reopened model can start
 * from the truth instead of a default. See {@link SessionActivity}; what is
 * inferred for v1 is `docs/decisions/v1-session-state.md`.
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
   * The failure of the last connect attempt that never reached the agent: a
   * refused ticket exchange (a ticket backend with a key), or a socket
   * that never opened (`SocketOpenError`, either backend). Cleared on
   * success and teardown; read by `certificateTrustLink`.
   */
  readonly connectFailure = signal<TicketFailure | null>(null);
  /**
   * Version of `sessionActivity` and `heldRequests`: bumped whenever either
   * changes, so reactive readers (the rail's running and needs-input marks)
   * re-read through `activityOf` and `hasHeldRequests`.
   */
  readonly activityRevision = signal(0);

  private readonly configInternal: WritableSignal<PersistedConnection>;
  /**
   * The current persisted config; kept fresh by `applyConfig`. A signal
   * behind a getter (`adapter` is the same shape), so template readers — the
   * rail row's name, the settings card — follow an edit the moment it lands,
   * without a navigation to re-render them.
   */
  get config(): PersistedConnection {
    return this.configInternal();
  }

  /**
   * The live adapter. A signal so that `capabilities` and `sessionApi` track
   * it: a session can be opened while the first connect is still in flight.
   */
  private readonly adapterInternal = signal<AgentAdapter | null>(null);
  /**
   * The knowledge of the last successful handshake — protocol version and
   * capabilities — stored beside the adapter rather than derived from it:
   * the socket is a door, not a store, and a disconnect closes the door
   * without discarding what the agent answered while the connection was
   * ready (a reconnect re-negotiates it). `agentInfo` and `authMethods`
   * are the same kind of knowledge, in their own signals. Null only until
   * the first successful connect.
   */
  private lastHandshake: { version: 1 | 2; capabilities: AgentCapabilities } | null = null;
  private readyPromise: Promise<AgentAdapter> | null = null;
  private backoffTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveFailures = 0;
  /**
   * A reconnect cycle is running: begun by a socket drop or a pressed
   * Reconnect, it holds the `reconnecting` status across its attempts and
   * their failures. Ends when one attempt succeeds, when the retries run
   * out, when the agent demands authentication, or when the connection is
   * disabled; attempts outside a cycle (the first connect, one a config
   * change triggers) report a failure terminally instead of retrying.
   */
  private reconnectCycleActive = false;
  private readonly projectCursors = new Map<string, string | null>();
  /**
   * Projects whose rail rows are fully shown rather than previewed, keyed
   * by `normalizeCwd`. In memory on purpose, where every other rail
   * expansion flag persists: a full view is a zoom the user asked for
   * once, and it ends where the asking context ends — the project
   * collapsing (`setProjectExpanded` clears the entry) or this tab
   * reloading — so no project can flood the rail for good. Cleared with
   * the session list it describes (`discardSessionList`).
   */
  private readonly fullyShownProjects = signal<ReadonlySet<string>>(new Set());
  /**
   * Sessions created or opened in this tab that the agent has never listed:
   * rows this tab keeps alive on its own (see `addLocalSession`). A listing
   * that includes one retires its fallback (`confirmListedSessions`).
   */
  private readonly localSessions = new Map<string, SessionSummary>();
  /**
   * Sessions the agent has listed at least once in this runtime's lifetime.
   * This is what an omission means: a session the agent listed and no longer
   * lists is gone, while a session it has never listed may be one it merely
   * does not list (no messages yet). Never cleared, so a fallback cannot be
   * re-stored for a session the agent has already taken over.
   */
  private readonly agentListedSessions = new Set<string>();
  private readonly sessionSubs = new Map<string, SessionSubscription>();
  /**
   * Requests the agent is waiting on, per session, for views that are not
   * showing them: ones that arrived with no subscriber, and ones a discarded
   * view handed back. Cleared with the adapter: the peer died, so the asks
   * fail on the agent's side without an answer from here.
   */
  private readonly heldRequests = new Map<string, PendingRequest[]>();
  /**
   * The last known foreground activity per session — reported (v2
   * `state_update`, v1's synthesised prompt and permission reports) or
   * inferred from live work evidence — surviving view switches for as long
   * as the connection lives. Never persisted. Bumped on
   * `activityRevision`; read through `activityOf`.
   */
  private readonly sessionActivity = new Map<string, SessionActivity>();
  /** Sessions whose open is in flight: replaying history, not live. */
  private readonly activityReplays = new Set<string>();
  /** Bracketed sessions whose replay already ended (`replayComplete` seen). */
  private readonly activityReplayBoundaries = new Set<string>();
  /** Pending demotion timers for inferred `running` entries. */
  private readonly decayTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Sessions whose inferred work was released by Stop, until when (epoch ms). */
  private readonly cancelQuietUntil = new Map<string, number>();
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
    this.configInternal = signal(config);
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

  readonly capabilities = computed(
    () => this.adapterInternal()?.capabilities ?? this.lastHandshake?.capabilities ?? null,
  );
  /**
   * The `open the server's page` link, offered in the rail's error pane when
   * the last failure may be a certificate this browser has not accepted yet.
   * Nothing detects the certificate: a failed ticket exchange, or a socket
   * that never opened, to a wss:// endpoint is indistinguishable from an
   * unreachable server, so the link is the remedy a user can try, not a
   * diagnosis. `certificateTrustUrl` keeps it to wss:// connections, so a
   * plain ws:// endpoint never shows it; null every other way.
   */
  readonly certificateTrustLink = computed(() =>
    this.connectFailure() === 'unreachable' ? certificateTrustUrl(this.config.url) : null,
  );
  readonly projects: Signal<Project[]> = computed(() =>
    buildProjectIndex(this.id, this.sessions(), this.subagents.associations()),
  );
  readonly version = computed(
    () => this.adapterInternal()?.version ?? this.lastHandshake?.version ?? null,
  );

  /** The door the outage closes: null while the adapter is torn down, so a
   * request can never go out on a dead socket. Knowledge stays; requests
   * do not. */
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
   * open. A changed URL reaches the next connect. The write is what the
   * readers of `config` re-render on — the service's runtime array does not
   * change with it — so a rename shows in the rail as soon as it is saved.
   */
  applyConfig(config: PersistedConnection): void {
    this.configInternal.set(config);
    if (config.enabled === false) {
      this.status.set('disabled');
      this.reconnectCycleActive = false;
      this.teardownAdapter();
      this.discardSessionList();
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

  /**
   * Open this row so its failure pane shows: the load-time auto-connect
   * failed (the service calls this from that path), and a fresh tab starts
   * with every row collapsed, so without this the failure hides behind a
   * tinted chevron and a hover. No connect attempt comes with the expansion
   * — the pane's own Reconnect is the retry path. A connection that did not
   * end its attempt at `error` or `auth-required` — healthy, disabled, or
   * cycling, whose status the cycle owns — is left alone.
   */
  revealFailure(): void {
    const status = this.status();
    if (status !== 'error' && status !== 'auth-required') return;
    this.expanded.set(true);
    this.service.setRailConnectionExpanded(this.id, true);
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
    // An attempt inside a reconnect cycle holds the `reconnecting` status:
    // the cycle is one state to watch, not a new one per attempt.
    const inCycle = this.reconnectCycleActive;
    const url = this.config.url;
    if (!inCycle) this.status.set('connecting');
    try {
      // The opener fetches a fresh ticket per socket (single-use as they
      // are), including for each of a negotiation's retries, and is the
      // plain socket whenever there is no credential.
      const openTransport = transportOpener(
        url,
        this.service.effectiveAuth(this.config),
        this.config,
      );
      if (!inCycle) this.status.set('initializing');
      const { adapter } = await negotiate(openTransport, (peer) => {
        void peer;
      });
      if (this.disposed) {
        adapter.dispose();
        throw new Error('Connection removed');
      }
      this.adapterInternal.set(adapter);
      this.lastHandshake = { version: adapter.version, capabilities: adapter.capabilities };
      this.consecutiveFailures = 0;
      this.reconnectCycleActive = false;
      this.agentInfo.set(adapter.agentInfo);
      this.authMethods.set(adapter.authMethods);
      this.status.set('ready');
      this.errorText.set(null);
      this.connectFailure.set(null);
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
      // A disable or a dispose mid-attempt set its own status and tore the
      // adapter down already; this failure belongs to neither.
      if (this.disposed || this.status() === 'disabled') throw err;
      this.teardownAdapter();
      this.connectFailure.set(connectFailureOf(err));
      const message = err instanceof Error ? err.message : String(err);
      const authDemand = /auth/i.test(message) && (this.authMethods()?.length ?? 0) > 0;
      const refused = err instanceof TicketError && isRefusedExchange(err.failure);
      // Every end of the connection drops the session list, in a cycle or
      // out; the in-cycle retries below are the exception, and
      // `discardSessionList` says why they keep it.
      if (authDemand || refused || !inCycle) this.discardSessionList();
      if (authDemand) {
        // Terminal inside a cycle or out: the agent demands credentials
        // only the user can supply, so retrying cannot succeed.
        this.reconnectCycleActive = false;
        this.status.set('auth-required');
        this.errorText.set(message);
        throw err;
      }
      // A refused exchange — wrong credentials (401), a refused origin
      // (403), or a token endpoint that refuses the browser or answers no
      // token — is terminal the same way: a retry presents the same
      // credential to the same server, so only the user changing the
      // connection can make the next attempt succeed. `error` states the
      // refusal, and the pane's Reconnect button is the way back once the
      // password, the token endpoint or the server's allowlist is fixed.
      if (refused) {
        this.reconnectCycleActive = false;
        this.status.set('error');
        this.errorText.set(message);
        throw err;
      }
      if (inCycle) {
        // One more failed attempt: stay `reconnecting`, say why in
        // `errorText`, and schedule the next try here — callers of
        // `ensureReady` swallow failures (a rail click, a refresh), so the
        // cycle cannot depend on them to keep itself going.
        this.errorText.set(message);
        this.scheduleReconnect();
        throw err;
      }
      if (err instanceof MissingSessionListError) {
        this.status.set('error');
        this.errorText.set(err.message);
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
    else this.applyActivityEvent(event.sessionId, event.event, sub);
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
    this.activityRevision.update((v) => v + 1);
  }

  /** Keep requests a discarded view was still showing, so the next view that
   * opens the session can answer them. */
  holdRequests(requests: readonly PendingRequest[]): void {
    for (const request of requests) {
      const held = this.heldRequests.get(request.sessionId) ?? [];
      if (!held.includes(request)) held.push(request);
      this.heldRequests.set(request.sessionId, held);
    }
    this.activityRevision.update((v) => v + 1);
  }

  /**
   * Take the requests held for a session, oldest first, clearing them. The
   * view that opens the session re-attaches them to its model.
   */
  takeHeldRequests(sessionId: string): PendingRequest[] {
    const held = this.heldRequests.get(sessionId);
    this.heldRequests.delete(sessionId);
    this.activityRevision.update((v) => v + 1);
    return held ?? [];
  }

  /** Forget a session's held requests: the session is going away. */
  dropHeldRequests(sessionId: string): void {
    this.heldRequests.delete(sessionId);
    this.activityRevision.update((v) => v + 1);
  }

  private pruneHeld(matches: (request: PendingRequest) => boolean): void {
    for (const [sessionId, held] of this.heldRequests) {
      const kept = held.filter((request) => !matches(request));
      if (kept.length === held.length) continue;
      if (kept.length === 0) this.heldRequests.delete(sessionId);
      else this.heldRequests.set(sessionId, kept);
      this.activityRevision.update((v) => v + 1);
    }
  }

  // -- session activity ------------------------------------------------------

  /**
   * The last known foreground activity of a session on this connection,
   * whether a view shows it or not. Reactive: reads `activityRevision`, so
   * template readers re-render when it changes. Null when the connection has
   * never heard anything about the session.
   */
  activityOf(sessionId: string): SessionActivity | null {
    this.activityRevision();
    return this.sessionActivity.get(sessionId) ?? null;
  }

  /** Whether the agent is waiting on a request no view shows. Reactive. */
  hasHeldRequests(sessionId: string): boolean {
    this.activityRevision();
    return (this.heldRequests.get(sessionId)?.length ?? 0) > 0;
  }

  /**
   * Bracket a session's history replay: while set, replayed `activity` is
   * history (not recorded) and content events are not evidence. A
   * `replayComplete` inside the bracket ends the history part: everything
   * after the boundary is live again, so a v2 agent's post-replay snapshot is
   * recorded. `endActivityReplay` closes the bracket however the replay went.
   */
  beginActivityReplay(sessionId: string): void {
    this.activityReplays.add(sessionId);
    this.activityReplayBoundaries.delete(sessionId);
  }

  endActivityReplay(sessionId: string): void {
    this.activityReplays.delete(sessionId);
    this.activityReplayBoundaries.delete(sessionId);
  }

  /**
   * Everything a dispatch does with a session's activity beyond handing the
   * event to a subscribed view. Reports are recorded whether or not a view
   * shows the session, so they survive navigation; live work evidence
   * upgrades a session the connection cannot otherwise see — v1 reports no
   * state at all — to inferred `running`, which decays to `unknown` when
   * the evidence goes quiet.
   */
  private applyActivityEvent(
    sessionId: string,
    event: SessionEvent,
    sub: SessionSubscription | undefined,
  ): void {
    if (event.t === 'replayComplete') {
      if (this.activityReplays.has(sessionId)) this.activityReplayBoundaries.add(sessionId);
      return;
    }
    if (event.t === 'activity') {
      // History replay carries past states; only what arrives after the
      // replay's boundary describes now.
      if (this.activityReplays.has(sessionId) && !this.activityReplayBoundaries.has(sessionId)) {
        return;
      }
      this.recordActivity(sessionId, {
        state: event.state,
        stopReason: event.stopReason,
        background: event.background,
      });
      return;
    }
    // A child session's history replays with its parent's load, so a
    // bracketed ancestor gates the child's evidence too.
    if (this.isActivityReplaying(sessionId)) return;

    if (isWorkEvidence(event) && this.inCancelQuiet(sessionId)) return;
    if (!isWorkEvidence(event)) {
      // A non-evidence event re-checks the decay without its timer: the
      // window may have lapsed while nothing arrived.
      this.demoteStaleInferred(sessionId, sub);
      return;
    }
    const current = this.sessionActivity.get(sessionId);
    if (current?.inferred && current.state === 'running') {
      this.refreshInferred(sessionId, event, current);
      return;
    }
    // A reported `running` or `requires_action` needs no inference, and
    // `idle` with live content is background work on an agent that reports
    // foreground state — not this session's foreground work.
    if (current && current.state !== 'unknown') return;
    // No knowledge at all, or `unknown`, and the agent is verifiably doing
    // work right now: `running`, inferred rather than reported.
    const entry: SessionActivity = {
      state: 'running',
      inferred: true,
      evidenceAt: Date.now(),
    };
    if (event.t === 'tool' && event.patch.status != null) {
      entry.toolLive = isNonTerminalToolStatus(event.patch.status);
    }
    this.sessionActivity.set(sessionId, entry);
    this.activityRevision.update((v) => v + 1);
    this.scheduleActivityDecay(sessionId);
    sub?.onEvent({ sessionId, event: { t: 'activity', state: 'running' } });
  }

  /** A reported state replaces everything inferred; reported states never decay. */
  private recordActivity(
    sessionId: string,
    snapshot: { state: ActivityState; stopReason?: string; background?: BackgroundItem[] },
  ): void {
    this.clearActivityDecay(sessionId);
    this.sessionActivity.set(sessionId, {
      state: snapshot.state,
      stopReason: snapshot.stopReason,
      background: snapshot.background,
    });
    this.activityRevision.update((v) => v + 1);
  }

  /** Live work evidence keeps an inferred `running` fresh, and a live tool
   * call extends how long silence may last. */
  private refreshInferred(sessionId: string, event: SessionEvent, entry: SessionActivity): void {
    entry.evidenceAt = Date.now();
    if (event.t === 'tool' && event.patch.status != null) {
      entry.toolLive = isNonTerminalToolStatus(event.patch.status);
    }
    this.scheduleActivityDecay(sessionId);
  }

  /** Schedule the demotion of an inferred `running` whose evidence went quiet. */
  private scheduleActivityDecay(sessionId: string): void {
    this.clearActivityDecay(sessionId);
    const entry = this.sessionActivity.get(sessionId);
    if (!entry?.inferred || entry.state !== 'running' || entry.evidenceAt === undefined) return;
    const remaining = entry.evidenceAt + inferredDecayMs(entry) - Date.now();
    const timer = setTimeout(
      () => {
        this.decayTimers.delete(sessionId);
        this.demoteStaleInferred(sessionId, this.sessionSubs.get(sessionId));
      },
      Math.max(remaining, 0),
    );
    this.decayTimers.set(sessionId, timer);
  }

  private clearActivityDecay(sessionId: string): void {
    const timer = this.decayTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.decayTimers.delete(sessionId);
  }

  /**
   * Demote an inferred `running` whose silence outlasted its evidence
   * window: the honest state is `unknown`, never `idle` — nothing observed
   * says the work ended. Runs on the timer and again on any non-evidence
   * event, so a reader re-checks even without the timer firing.
   */
  private demoteStaleInferred(sessionId: string, sub: SessionSubscription | undefined): void {
    const entry = this.sessionActivity.get(sessionId);
    if (!entry?.inferred || entry.state !== 'running' || entry.evidenceAt === undefined) return;
    if (Date.now() - entry.evidenceAt < inferredDecayMs(entry)) return;
    this.clearActivityDecay(sessionId);
    this.sessionActivity.set(sessionId, { state: 'unknown' });
    this.activityRevision.update((v) => v + 1);
    sub?.onEvent({ sessionId, event: { t: 'activity', state: 'unknown' } });
  }

  /**
   * The user pressed Stop on a session whose `running` was inferred. The
   * turn's end is not observable here — v1 delivers it only to the prompt's
   * own requester — so waiting for an `idle` would never end: the session
   * becomes `unknown` at once, and the cancelled agent's closing updates do
   * not infer it back to `running`. Returns false, changing nothing, when
   * the state is reported, where the agent's own report ends the wait.
   */
  releaseInferredRunning(sessionId: string): boolean {
    const entry = this.sessionActivity.get(sessionId);
    if (!entry?.inferred || entry.state !== 'running') return false;
    this.clearActivityDecay(sessionId);
    this.sessionActivity.set(sessionId, { state: 'unknown' });
    this.cancelQuietUntil.set(sessionId, Date.now() + CANCEL_QUIET_MS);
    this.activityRevision.update((v) => v + 1);
    this.sessionSubs
      .get(sessionId)
      ?.onEvent({ sessionId, event: { t: 'activity', state: 'unknown' } });
    return true;
  }

  private inCancelQuiet(sessionId: string): boolean {
    const until = this.cancelQuietUntil.get(sessionId);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    this.cancelQuietUntil.delete(sessionId);
    return false;
  }

  /**
   * The socket is gone, so whether a session is working stopped being
   * observable: working and waiting sessions become `unknown` — the turn may
   * or may not survive on the agent, and v1 cannot ask. `idle` stays
   * `idle`: nothing was happening, and an end reason stays with it.
   */
  private demoteUnobservableActivity(): void {
    for (const timer of this.decayTimers.values()) clearTimeout(timer);
    this.decayTimers.clear();
    let changed = false;
    for (const [sessionId, entry] of this.sessionActivity) {
      if (entry.state === 'running' || entry.state === 'requires_action') {
        this.sessionActivity.set(sessionId, { state: 'unknown' });
        changed = true;
      }
    }
    if (changed) this.activityRevision.update((v) => v + 1);
  }

  /** A session replays while it or any of its ancestor sessions does. */
  private isActivityReplaying(sessionId: string): boolean {
    let id: string | undefined = sessionId;
    const seen = new Set<string>();
    while (id !== undefined && !seen.has(id)) {
      seen.add(id);
      if (this.activityReplays.has(id)) return true;
      id = this.subagents.associations().get(id)?.parentSessionId ?? undefined;
    }
    return false;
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
    if (next.title === current.title && next.updatedAt === current.updatedAt) return;
    this.sessions.update((list) => list.map((s) => (s.sessionId === sessionId ? next : s)));
  }

  private handleSocketClosed(err: Error | null): void {
    if (this.disposed) return;
    this.teardownAdapter();
    this.subagents.unconfirmAll();
    if (this.status() === 'disabled' || this.status() === 'error') return;
    // The drop starts a reconnect cycle, which owns the status until it ends.
    this.reconnectCycleActive = true;
    this.status.set('reconnecting');
    this.errorText.set(err ? `Connection lost: ${err.message}` : 'Connection lost');
    for (const cb of this.closedCbs) cb();
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    // A runtime disposed or disabled while an attempt was in flight must not
    // arm another wait.
    if (this.disposed || this.status() === 'disabled') return;
    if (this.backoffTimer) return;
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures > MAX_CONSECUTIVE_FAILURES) {
      this.reconnectCycleActive = false;
      this.status.set('error');
      this.errorText.set('Reconnect failed repeatedly; press Reconnect to retry.');
      this.discardSessionList();
      return;
    }
    const attempt = Math.min(this.consecutiveFailures, 6);
    const base = Math.min(BACKOFF_BASE_MS * 2 ** (attempt - 1), BACKOFF_CAP_MS);
    const jittered = base * (0.75 + Math.random() * 0.5);
    this.backoffTimer = setTimeout(() => {
      this.backoffTimer = null;
      void this.ensureReady().catch(() => this.scheduleNextAttempt());
    }, jittered);
  }

  /**
   * The next attempt after a failed one reached the catch of an
   * `ensureReady` caller — a backoff timer, `ping`, a pressed Reconnect:
   * only while the cycle is still running. `connect` ends the cycle on the
   * failures a retry cannot fix, and a catch that re-arms here would
   * restart what it just ended.
   */
  private scheduleNextAttempt(): void {
    if (!this.reconnectCycleActive) return;
    this.scheduleReconnect();
  }

  /**
   * Skips the wait of a pending reconnect backoff, called when the browser
   * comes back online or the tab becomes visible. The status reads
   * `reconnecting` for the whole of a cycle — its attempts and its waits —
   * so whenever a wait is pending, it can be shortened.
   */
  ping(): void {
    if (this.status() === 'reconnecting' && this.backoffTimer) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
      void this.ensureReady().catch(() => this.scheduleNextAttempt());
    }
  }

  /**
   * A pressed Reconnect begins a fresh cycle; the status holds until it ends.
   * A success fetches the list like the expand path does: a cycle begun from
   * an error starts with the list that the error dropped.
   */
  reconnect(): void {
    this.consecutiveFailures = 0;
    this.teardownAdapter();
    this.reconnectCycleActive = true;
    this.status.set('reconnecting');
    this.errorText.set(null);
    void this.ensureReady()
      .then(() => this.refresh())
      .catch(() => this.scheduleNextAttempt());
  }

  private teardownAdapter(): void {
    if (this.backoffTimer) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    this.connectFailure.set(null);
    this.subagents.clearReplays();
    this.heldRequests.clear();
    this.demoteUnobservableActivity();
    this.activityRevision.update((v) => v + 1);
    const adapter = this.adapterInternal();
    this.adapterInternal.set(null);
    if (adapter) adapter.dispose();
  }

  // -- session list -----------------------------------------------------------

  /** Coalesces concurrent `refresh()` calls: one in-flight list. */
  private refreshInFlight: Promise<void> | null = null;
  /**
   * When the last complete full listing ended (epoch ms); null when none
   * has. Only a completed listing retires the focus refresh — a failed one
   * and a project's partial load say nothing about the whole list's age.
   */
  private lastListedAt: number | null = null;

  /** Reload the whole listing, replacing it (fallbacks are kept). */
  refresh(): Promise<void> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const promise = this.refreshOnce().finally(() => {
      if (this.refreshInFlight === promise) this.refreshInFlight = null;
    });
    this.refreshInFlight = promise;
    return promise;
  }

  /**
   * The window-focus refresh: nothing but the listing's own age gates it,
   * because a younger one is fresh (see `FOCUS_REFRESH_MIN_AGE_MS`). The
   * ready-and-expanded check lives here so the focus policy is defined in
   * one place, not in every listener that calls this.
   */
  refreshOnFocus(): void {
    if (this.status() !== 'ready' || !this.expanded()) return;
    if (this.lastListedAt !== null && Date.now() - this.lastListedAt < FOCUS_REFRESH_MIN_AGE_MS)
      return;
    void this.refresh();
  }

  private async refreshOnce(): Promise<void> {
    const adapter = await this.ensureReady().catch(() => null);
    if (!adapter) return;
    this.listing.set(true);
    try {
      // The whole listing, not a first page: a newest-first page spans every
      // project, so the oldest rows sit beyond it, and a project whose newest
      // session is that old has no row in the page — no node in the rail, and
      // nothing to expand into a `cwd`-filtered load. Pages are followed to
      // the cursor's end, capped by MAX_LIST_PAGES.
      const listed: SessionSummary[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const result = await adapter.sessionApi.list({ cursor });
        listed.push(...result.sessions);
        cursor = result.nextCursor;
        if (cursor === undefined) break;
      }
      // The per-project cursors belong to the list being replaced; each
      // project's expand re-establishes its paging.
      this.confirmListedSessions(listed);
      this.projectCursors.clear();
      this.sessions.set(this.mergeSessions(listed));
      this.lastListedAt = Date.now();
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
      this.confirmListedSessions(result.sessions);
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
      this.confirmListedSessions(result.sessions);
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

  projectKeyOf(cwd: string): string {
    return projectKey(this.id, cwd);
  }

  isProjectExpanded(cwd: string): boolean {
    return this.service.isProjectExpanded(this.id, cwd);
  }

  setProjectExpanded(cwd: string, expanded: boolean): void {
    this.service.setProjectExpanded(this.id, cwd, expanded);
    // A collapsed project forgets its full view: reopening starts at the
    // preview, so the rail never re-floods on its own.
    if (!expanded) this.setProjectFullyShown(cwd, false);
  }

  /** Whether an expanded project shows every loaded root row, not its preview. */
  isProjectFullyShown(cwd: string): boolean {
    return this.fullyShownProjects().has(normalizeCwd(cwd));
  }

  setProjectFullyShown(cwd: string, shown: boolean): void {
    const key = normalizeCwd(cwd);
    const next = new Set(this.fullyShownProjects());
    if (shown === next.has(key)) return;
    if (shown) next.add(key);
    else next.delete(key);
    this.fullyShownProjects.set(next);
  }

  /** Whether a parent session's subagent children are expanded in this tab. */
  isSubagentGroupExpanded(parentSessionId: string): boolean {
    return this.service.isSubagentGroupExpanded(this.id, parentSessionId);
  }

  setSubagentGroupExpanded(parentSessionId: string, expanded: boolean): void {
    this.service.setSubagentGroupExpanded(this.id, parentSessionId, expanded);
  }

  /**
   * Keep a session created or opened in this tab listed while the agent has
   * never listed it, since some agents list no session without messages. A
   * session the agent has listed is the agent's to show: nothing is stored
   * for it, so a listing that omits it takes its row away.
   */
  addLocalSession(session: SessionSummary): void {
    if (this.agentListedSessions.has(session.sessionId)) return;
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

  /**
   * Drop the session list and its cursors: the connection that reported them
   * has ended without being ready, so a later attempt — `connecting`, a
   * `reconnecting` cycle begun by a pressed Reconnect — must not show the
   * last successful connection's projects as if they were current. A cycle
   * begun by a socket drop keeps the list (the connection was ready until
   * it dropped, and the cycle's success re-verifies it in place); that path
   * never calls this. The next `refresh` fetches from empty, and the
   * sessions this tab created (`localSessions`) re-merge then.
   */
  private discardSessionList(): void {
    this.sessions.set([]);
    this.projectCursors.clear();
    this.fullyShownProjects.set(new Set());
  }

  /**
   * A listing arrived: every session in it is the agent's own from here on,
   * so its fallback (if one was kept) retires. Merging afterwards cannot
   * resurrect what the agent has taken over.
   */
  private confirmListedSessions(list: readonly SessionSummary[]): void {
    for (const s of list) {
      this.agentListedSessions.add(s.sessionId);
      this.localSessions.delete(s.sessionId);
    }
  }

  /** The agent's list plus the fallback rows of sessions it has never listed. */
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

/**
 * The last known foreground activity of one session on this connection.
 * Reported entries stay until another report replaces them; inferred ones
 * (`inferred`) carry the decay bookkeeping. Not persisted: a new connection
 * starts with no knowledge, and v2 agents report the truth on resume.
 */
export interface SessionActivity {
  state: ActivityState;
  /** Present when the report ended foreground work (an `idle`). */
  stopReason?: string;
  background?: BackgroundItem[];
  /** True when `running` was inferred from live work evidence, not reported. */
  inferred?: boolean;
  /** When the last evidence arrived (epoch ms); drives the inferred decay. */
  evidenceAt?: number;
  /** The newest observed tool call was still non-terminal at the last evidence. */
  toolLive?: boolean;
}

/**
 * Events an agent emits only while work runs: content and actions, not
 * metadata. A usage or title update does not qualify — agents emit both
 * exactly when a turn ends, so reading either as work would show a spinner
 * precisely when the work stopped.
 */
function isWorkEvidence(event: SessionEvent): boolean {
  switch (event.t) {
    case 'message':
    case 'tool':
    case 'toolContentChunk':
    case 'terminal':
    case 'terminalOutput':
    case 'plan':
    case 'planRemoved':
    case 'compaction':
    case 'compactionSummary':
    case 'sessionMessage':
      return true;
    default:
      return false;
  }
}

function isNonTerminalToolStatus(status: string): boolean {
  return status === 'pending' || status === 'in_progress' || status === 'paused';
}

/**
 * The pre-agent failure of a connect attempt: a refused ticket exchange, or
 * a socket that never opened. Every other failure reached the agent, or its
 * absence, and says so for itself.
 */
function connectFailureOf(err: unknown): TicketFailure | null {
  if (err instanceof TicketError) return err.failure;
  if (err instanceof SocketOpenError) return 'unreachable';
  return null;
}

/**
 * A ticket failure no retry can fix: the server refused this client's key or
 * origin, or the token endpoint refused the browser or answered a shape the
 * configured paths cannot read — only the user can change either. The other
 * failures stay retryable — `unreachable` and `token-unreachable` are the
 * transient cases a cycle exists to outlast, and `wrong-backend` may be a
 * proxy answering while the server restarts — so `connect` ends a cycle on
 * a refusal at once instead of spending its attempts on it.
 */
function isRefusedExchange(failure: TicketFailure): boolean {
  return (
    failure === 'wrong-credentials' ||
    failure === 'not-allowed' ||
    failure === 'token-refused' ||
    failure === 'token-malformed'
  );
}

/** How long an inferred `running` may stay quiet: longer while the newest
 * observed tool call was still live, since a tool can run quietly for a long
 * time. */
function inferredDecayMs(entry: SessionActivity): number {
  return entry.toolLive ? TOOL_DECAY_MS : EVIDENCE_DECAY_MS;
}
