/**
 * The wire between the fake agent's sockets and its brain.
 *
 * A `Wire` is the `Transport` one brain attachment talks over. Every frame in
 * and out is recorded from the raw wire text, parsed independently with
 * `JSON.parse`, and correlated by request id, so a framing or id-correlation
 * bug in the shared `RpcPeer` shows in the log as the wire saw it. Faults and
 * the per-method call cap are applied to inbound requests here, before the
 * brain sees them. The in-flight tracking feeds `settled()` and the agent-side
 * oracles (`AgentOracleKind`). `WireHub` holds what is shared by all sockets of
 * one server: the log, the faults, the violations and the oracle allowances.
 */

import type { AnyMessage, JsonRpcId } from '../../src/app/core/acp/transport/wire';
import { isNotification, isRequest, isResponse } from '../../src/app/core/acp/transport/wire';
import type { RpcRequest } from '../../src/app/core/acp/transport/wire';
import type { Transport } from '../../src/app/core/acp/transport/transport';

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

export type Profile = 'v2' | 'v1' | 'v1-minimal' | 'no-list';

export const PROFILES: readonly Profile[] = ['v2', 'v1', 'v1-minimal', 'no-list'];

// ---------------------------------------------------------------------------
// Faults
// ---------------------------------------------------------------------------

export type FaultAction =
  | { t: 'delay'; ms: number }
  | { t: 'hang' }
  | { t: 'error'; code: number; message: string; data?: unknown }
  | { t: 'respond'; result: unknown }
  | { t: 'dropResponse' };

/**
 * Narrows a fault: to one profile, to a socket ordinal (`'first'`/`'second'`
 * per profile; later sockets cannot be targeted), and `once` consumes it on the
 * first match. Without a scope a fault applies to all sockets of all profiles
 * and is sticky until `reset()`. Only requests match faults, never
 * notifications.
 */
export interface Scope {
  profile?: Profile;
  socket?: 'first' | 'second';
  once?: boolean;
}

export interface FaultEntry {
  method: string;
  action: FaultAction;
  scope: Scope;
}

// ---------------------------------------------------------------------------
// Log
// ---------------------------------------------------------------------------

/** One raw wire frame, as the wire saw it. */
export interface LogEntry {
  /** Socket identity: `${profile}#${ordinal}`. */
  socket: string;
  profile: Profile;
  /** `in` = app → agent, `out` = agent → app. */
  dir: 'in' | 'out';
  /** The request/notification method; for responses, the correlated method. */
  method: string | null;
  id: JsonRpcId | null;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
  /** Wall-clock ms. */
  t: number;
  /** Insertion order, also the `Marker` space. */
  seq: number;
}

/** A point in the log for `count(method, since)` scoping. */
export type Marker = number;

// ---------------------------------------------------------------------------
// Oracles (agent side)
// ---------------------------------------------------------------------------

export type AgentOracleKind = 'rpc-cap' | 'unhandled-rpc' | 'duplicate-request' | 'socket-close';

export interface Violation {
  kind: string;
  detail: string;
}

/** Server-side oracle configuration, mutated by the fixtures' `allow` API. */
export interface OracleConfig {
  /** Declared expected socket closes (UI disable/delete, rejected at connect). */
  allowSocketClose: boolean;
  /** Per-method call-cap overrides, raised by `allow.rpcCap`. */
  capOverrides: Map<string, number>;
  allowUnhandledRpc: RegExp[];
  allowDuplicate: boolean;
  /** Default per-method call cap; see `Wire.onAppRequest`. */
  capDefault: number;
}

// ---------------------------------------------------------------------------
// Socket state
// ---------------------------------------------------------------------------

/** An app → agent request in flight on one socket. */
export interface PendingAppRequest {
  id: JsonRpcId;
  method: string;
  params: unknown;
  /** Hung by a `hang`/`dropResponse` fault (or a closed socket): exempt from `settled()`. */
  hung: boolean;
  /** A `delay` fault: the brain's answer is held for the given ms. */
  delayMs: number | null;
  t: number;
}

/** An agent → app request (permission / elicitation) in flight on one socket. */
interface PendingAgentRequest {
  id: JsonRpcId;
  method: string;
  sessionId: string | null;
  t: number;
}

export interface SocketState {
  label: string;
  profile: Profile;
  /** 1-based ordinal within the profile; `'first'` = 1, `'second'` = 2. */
  ordinal: number;
  appInFlight: Map<JsonRpcId, PendingAppRequest>;
  agentInFlight: Map<JsonRpcId, PendingAgentRequest>;
  closed: boolean;
  closeReason: 'remote' | 'dropped' | 'reset' | null;
  /** Declared by a test drop (`dropSockets`, `dropOnMethod`): its close is expected. */
  dropped: boolean;
  /**
   * Set when this socket answered a v2-shaped `initialize` with anything but
   * protocol version 2 (an error included): the client's negotiation retry
   * disposes it, which is an expected close.
   */
  negotiationStale: boolean;
}

// ---------------------------------------------------------------------------
// The hub: shared by all sockets of one server
// ---------------------------------------------------------------------------

export class WireHub {
  readonly entries: LogEntry[] = [];
  readonly faults: FaultEntry[] = [];
  readonly violations: Violation[] = [];
  readonly sockets = new Map<string, SocketState>();
  readonly config: OracleConfig = {
    allowSocketClose: false,
    capOverrides: new Map<string, number>(),
    allowUnhandledRpc: [],
    allowDuplicate: false,
    capDefault: 25,
  };

  private t0 = Date.now();
  private seq = 0;
  private ordinals = new Map<Profile, number>();
  /** A method whose arrival drops the socket it arrived on, once. */
  dropOnMethod: string | null = null;

  register(profile: Profile): SocketState {
    const ordinal = (this.ordinals.get(profile) ?? 0) + 1;
    this.ordinals.set(profile, ordinal);
    const state: SocketState = {
      label: `${profile}#${ordinal}`,
      profile,
      ordinal,
      appInFlight: new Map(),
      agentInFlight: new Map(),
      closed: false,
      closeReason: null,
      dropped: false,
      negotiationStale: false,
    };
    this.sockets.set(state.label, state);
    return state;
  }

  add(partial: Omit<LogEntry, 't' | 'seq'>): LogEntry {
    this.seq += 1;
    const entry: LogEntry = { ...partial, t: Date.now() - this.t0, seq: this.seq };
    this.entries.push(entry);
    return entry;
  }

  /** First fault matching a request on the given socket. */
  matchFault(state: SocketState, method: string): FaultEntry | null {
    const index = this.faults.findIndex(
      (fault) =>
        fault.method === method &&
        (fault.scope.profile === undefined || fault.scope.profile === state.profile) &&
        (fault.scope.socket === undefined ||
          fault.scope.socket ===
            (state.ordinal === 1 ? 'first' : state.ordinal === 2 ? 'second' : 'later')),
    );
    if (index < 0) return null;
    const fault = this.faults[index];
    if (fault.scope.once) this.faults.splice(index, 1);
    return fault;
  }

  /** App → agent requests with this method so far: the number the call cap measures (per profile). */
  countCalls(profile: Profile, method: string): number {
    return this.entries.filter(
      (e) => e.profile === profile && e.dir === 'in' && e.method === method,
    ).length;
  }

  count(method: string, since?: Marker): number {
    return this.entries.filter(
      (e) => e.dir === 'in' && e.method === method && (since === undefined || e.seq > since),
    ).length;
  }

  mark(): Marker {
    return this.seq;
  }

  record(kind: AgentOracleKind, detail: string): void {
    this.violations.push({ kind, detail });
  }

  /** Remove recorded violations (the oracle proof acknowledges what it fired). */
  acknowledge(kind: AgentOracleKind, pattern?: RegExp): void {
    for (let i = this.violations.length - 1; i >= 0; i--) {
      const violation = this.violations[i];
      if (violation.kind === kind && (pattern === undefined || pattern.test(violation.detail))) {
        this.violations.splice(i, 1);
      }
    }
  }

  /** Violations not covered by the current allowances. */
  unallowed(): Violation[] {
    return this.violations.filter((violation) => {
      switch (violation.kind as AgentOracleKind) {
        case 'socket-close':
          return !this.config.allowSocketClose;
        case 'unhandled-rpc':
          return !this.config.allowUnhandledRpc.some((re) => re.test(violation.detail));
        case 'duplicate-request':
          return !this.config.allowDuplicate;
        default:
          return true;
      }
    });
  }

  // -- quiet / in-flight ---------------------------------------------------

  /**
   * What `settled()` needs: the requests still in flight (with its exemptions
   * applied) and the time of the last frame in either direction.
   */
  settleStatus(): {
    inFlight: Array<{ socket: string; method: string; params: unknown }>;
    lastFrameT: number;
  } {
    const blockedSessions = new Set<string>();
    for (const state of this.sockets.values()) {
      for (const agent of state.agentInFlight.values()) {
        if (agent.sessionId) blockedSessions.add(agent.sessionId);
      }
    }
    const inFlight: Array<{ socket: string; method: string; params: unknown }> = [];
    for (const state of this.sockets.values()) {
      for (const request of state.appInFlight.values()) {
        if (request.hung) continue;
        if (request.method === 'session/prompt') {
          const sessionId = sessionIdOf(request.params);
          if (sessionId && blockedSessions.has(sessionId)) continue;
        }
        inFlight.push({ socket: state.label, method: request.method, params: request.params });
      }
    }
    const last = this.entries[this.entries.length - 1];
    return { inFlight, lastFrameT: last ? last.t : -Infinity };
  }

  reset(): void {
    this.entries.length = 0;
    this.faults.length = 0;
    this.violations.length = 0;
    this.sockets.clear();
    this.ordinals.clear();
    this.dropOnMethod = null;
    this.t0 = Date.now();
    this.seq = 0;
    this.config.allowSocketClose = false;
    this.config.capOverrides.clear();
    this.config.allowUnhandledRpc = [];
    this.config.allowDuplicate = false;
  }
}

function sessionIdOf(params: unknown): string | null {
  const sessionId = (params as { sessionId?: unknown } | null | undefined)?.sessionId;
  return typeof sessionId === 'string' ? sessionId : null;
}

function paramsOf(message: AnyMessage): unknown {
  return (message as { params?: unknown }).params;
}

// ---------------------------------------------------------------------------
// The wire: a `Transport` for the brain over a raw socket transport
// ---------------------------------------------------------------------------

/**
 * Sits between the raw socket and the brain's `RpcPeer`: the brain attaches to
 * this as its transport.
 */
export class Wire implements Transport {
  private readonly queue: AnyMessage[] = [];
  private notify: (() => void) | null = null;
  private ended = false;
  private closedResolve: (() => void) | null = null;
  readonly closed: Promise<void>;
  /** Timers held for delayed responses, cleared when the socket closes. */
  private readonly delayTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    readonly state: SocketState,
    private readonly hub: WireHub,
    private readonly sendRaw: (text: string) => void,
    /** A test-declared drop: marks the close expected. */
    private readonly dropSocket: () => void,
    /** The app side disposing its peer (`RpcPeer.dispose`): closes the socket
     * without a test declaration, so a spurious disposal still violates. */
    private readonly disposeSocket: () => void,
  ) {
    this.closed = new Promise<void>((resolve) => {
      this.closedResolve = resolve;
    });
  }

  // -- inbound (app → agent) --------------------------------------------------

  /** A raw text frame arrived from the app. */
  onRawFrame(raw: string): void {
    if (this.state.closed) return;
    const message = this.parse(raw);
    if (!message) return;
    this.onAppMessage(message);
  }

  private parse(raw: string): AnyMessage | null {
    try {
      const parsed = JSON.parse(raw) as AnyMessage;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed;
    } catch {
      this.hub.record(
        'unhandled-rpc',
        `malformed frame on ${this.state.label}: ${raw.slice(0, 200)}`,
      );
      return null;
    }
  }

  private onAppMessage(message: AnyMessage): void {
    if (isResponse(message)) {
      // The app answered an agent-initiated request (permission, elicitation).
      const pending = this.state.agentInFlight.get(message.id);
      const method = pending?.method ?? null;
      if (pending) this.state.agentInFlight.delete(message.id);
      this.log('in', method, message.id, message);
      this.deliverToBrain(message);
      return;
    }
    if (isRequest(message)) {
      this.onAppRequest(message);
      return;
    }
    if (isNotification(message)) {
      if (this.hub.dropOnMethod === message.method) {
        this.log('in', message.method, null, message);
        this.hub.dropOnMethod = null; // consumed: one drop per declaration
        this.dropSocket();
        return;
      }
      this.log('in', message.method, null, message);
      this.deliverToBrain(message);
      return;
    }
    // Not valid JSON-RPC 2.0 (e.g. a batch): logged, not passed on.
    this.log('in', null, null, message);
  }

  /**
   * `$/cancel_request` for every agent-initiated request still in flight: the
   * agent withdrew them. The client answers each with the cancellation
   * error, which settles the request here as usual.
   */
  withdrawAgentRequests(): void {
    for (const id of [...this.state.agentInFlight.keys()]) {
      this.send({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: id } });
    }
  }

  /** An out-of-band `elicitation/complete` for a URL-mode elicitation. */
  completeElicitation(elicitationId: string): void {
    this.send({ jsonrpc: '2.0', method: 'elicitation/complete', params: { elicitationId } });
  }

  private onAppRequest(message: RpcRequest): void {
    const method = message.method;
    const id = message.id;
    const params = paramsOf(message) ?? null;

    // The call cap, counted per profile across its sockets. A request that
    // arrives after more than `cap` calls of its method is answered with an
    // error, so a runaway loop ends instead of eating memory, and is recorded
    // as one `rpc-cap` violation per method. The cap is `OracleConfig.capDefault`, raised per method by
    // `allow.rpcCap`.
    const calls = this.hub.countCalls(this.state.profile, method);
    const cap = this.hub.config.capOverrides.get(method) ?? this.hub.config.capDefault;
    if (calls > cap) {
      if (!this.hub.violations.some((v) => v.kind === 'rpc-cap' && v.detail.startsWith(method))) {
        this.hub.record('rpc-cap', `${method}: ${calls} calls (cap ${cap})`);
      }
      this.respondRaw(id, {
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: `rpc cap exceeded for ${method}` },
      });
      return;
    }

    // Duplicate in-flight detection: same method + params twice.
    const paramsKey = JSON.stringify(params ?? null);
    let duplicate = false;
    for (const pending of this.state.appInFlight.values()) {
      if (pending.method === method && JSON.stringify(pending.params ?? null) === paramsKey) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) {
      this.hub.record(
        'duplicate-request',
        `${method} already in flight on ${this.state.label} with the same params`,
      );
    }

    this.log('in', method, id, message);

    if (this.hub.dropOnMethod === method) {
      this.hub.dropOnMethod = null; // consumed: one drop per declaration
      this.dropSocket();
      return;
    }

    const fault = this.hub.matchFault(this.state, method);
    const pending: PendingAppRequest = {
      id,
      method,
      params,
      hung: fault?.action.t === 'hang' || fault?.action.t === 'dropResponse',
      delayMs: fault?.action.t === 'delay' ? fault.action.ms : null,
      t: Date.now(),
    };
    this.state.appInFlight.set(id, pending);
    switch (fault?.action.t) {
      case 'hang':
        return; // never answered; the handler does not run
      case 'error':
        this.respondRaw(id, {
          jsonrpc: '2.0',
          id,
          error: {
            code: fault.action.code,
            message: fault.action.message,
            data: fault.action.data,
          },
        });
        return;
      case 'respond':
        this.respondRaw(id, { jsonrpc: '2.0', id, result: fault.action.result });
        return;
      default:
        this.deliverToBrain(message);
    }
  }

  // -- outbound (brain → app) ---------------------------------------------------

  send(message: AnyMessage): void {
    if (this.state.closed) return;
    if (isResponse(message)) {
      const pending = this.state.appInFlight.get(message.id);
      if (pending) {
        this.state.appInFlight.delete(message.id);
        if (pending.hung) return; // dropResponse: the handler ran, the answer is lost
        this.noteNegotiation(message, pending);
        if (pending.delayMs !== null) {
          // delay: hold the answer, then send it unchanged.
          const timer = setTimeout(() => {
            this.delayTimers.delete(timer);
            this.log('out', pending.method, message.id, message);
            this.sendRaw(JSON.stringify(message));
          }, pending.delayMs);
          this.delayTimers.add(timer);
          return;
        }
        this.log('out', pending.method, message.id, message);
        this.sendRaw(JSON.stringify(message));
        return;
      }
      this.log('out', null, message.id, message);
      this.sendRaw(JSON.stringify(message));
      return;
    }
    // A request or notification from the brain.
    if (isRequest(message)) {
      this.state.agentInFlight.set(message.id, {
        id: message.id,
        method: message.method,
        sessionId: sessionIdOf(paramsOf(message)),
        t: Date.now(),
      });
    }
    const method = (message as { method?: string }).method ?? null;
    const id = (message as { id?: JsonRpcId }).id ?? null;
    this.log('out', method, id, message);
    this.sendRaw(JSON.stringify(message));
  }

  /** Mark a socket that failed to negotiate protocol v2 (see `SocketState.negotiationStale`). */
  private noteNegotiation(response: AnyMessage, pending: PendingAppRequest): void {
    if (pending.method !== 'initialize') return;
    const requested = (pending.params as { protocolVersion?: unknown } | null | undefined)
      ?.protocolVersion;
    if (requested !== 2) return;
    const answered =
      'error' in response
        ? undefined
        : (
            (response as { result?: unknown }).result as {
              protocolVersion?: unknown;
            } | null
          )?.protocolVersion;
    if (answered !== 2) this.state.negotiationStale = true;
  }

  // -- plumbing -----------------------------------------------------------------

  private log(
    dir: 'in' | 'out',
    method: string | null,
    id: JsonRpcId | null,
    message: AnyMessage,
  ): void {
    this.hub.add({
      socket: this.state.label,
      profile: this.state.profile,
      dir,
      method,
      id,
      params: paramsOf(message),
      result: (message as { result?: unknown }).result,
      error:
        'error' in message && message.error
          ? { code: message.error.code, message: message.error.message }
          : undefined,
    });
    if (
      dir === 'out' &&
      'error' in message &&
      message.error?.code === -32601 &&
      !this.hub.config.allowUnhandledRpc.some((re) => re.test(message.error!.message))
    ) {
      this.hub.record('unhandled-rpc', message.error.message);
    }
  }

  private respondRaw(id: JsonRpcId, response: AnyMessage): void {
    // A fault-generated answer settles the request like any other response.
    const pending = this.state.appInFlight.get(id);
    if (pending) this.state.appInFlight.delete(id);
    // A fault answer to `initialize` stands for the negotiation fallbacks (a v1
    // answer, an error): the client retries on a fresh socket and disposes
    // this one, so its close is expected.
    if (pending?.method === 'initialize') this.state.negotiationStale = true;
    this.log('out', pending?.method ?? 'fault', id, response);
    this.sendRaw(JSON.stringify(response));
  }

  private deliverToBrain(message: AnyMessage): void {
    this.queue.push(message);
    if (this.queue.length === 1) this.notify?.();
  }

  /** The brain's read loop: parsed frames that passed fault/cap checks. */
  private async *iterate(): AsyncGenerator<AnyMessage> {
    while (true) {
      while (this.queue.length > 0) {
        yield this.queue.shift()!;
      }
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.notify = () => {
          this.notify = null;
          resolve();
        };
      });
    }
  }

  readonly messages: Transport['messages'] = {
    [Symbol.asyncIterator]: () => this.iterate(),
  };

  /**
   * The socket closed. Only `'remote'` (the socket's own close event, whoever
   * initiated it) can violate; `'dropped'` and `'reset'` are test-driven.
   */
  onSocketClosed(reason: 'remote' | 'dropped' | 'reset'): void {
    if (this.state.closed) return;
    // Captured before the exemption below: a request hung by a fault makes
    // the app's disposal of this socket expected.
    const hadHungRequests = this.hasHungRequests();
    this.state.closed = true;
    this.state.closeReason = reason;
    // Requests on a closed socket can never be answered: exempt them from
    // `settled()` so a drop does not look like permanent in-flight work.
    for (const pending of this.state.appInFlight.values()) pending.hung = true;
    this.state.agentInFlight.clear();
    for (const timer of this.delayTimers) clearTimeout(timer);
    this.delayTimers.clear();
    this.ended = true;
    this.notify?.();
    this.closedResolve?.();
    if (reason === 'remote') {
      // Expected only in the cases listed under "Expected socket closes" in
      // the README of this directory.
      const expected =
        this.state.negotiationStale ||
        this.state.dropped ||
        hadHungRequests ||
        this.hub.config.allowSocketClose;
      if (!expected) {
        this.hub.record(
          'socket-close',
          `${this.state.label} closed unexpectedly (app dropped its own socket or the network did); last frame: ${this.lastFrameLabel()}`,
        );
      }
    }
  }

  private hasHungRequests(): boolean {
    for (const pending of this.state.appInFlight.values()) {
      if (pending.hung) return true;
    }
    return false;
  }

  private lastFrameLabel(): string {
    const last = this.hub.entries.filter((e) => e.socket === this.state.label).pop();
    return last ? `${last.dir} ${last.method ?? '(response)'}` : '(no frames)';
  }

  close(): void {
    // The brain's `RpcPeer.dispose`. Not a test-declared drop: the close
    // still goes through the expectation rules in `onSocketClosed`.
    this.disposeSocket();
  }
}
