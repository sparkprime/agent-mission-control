import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { CapabilityPatch, FakeAgent } from './brain/agent';
import { FakeAgentV1 } from './brain/v1';
import { FakeAgentV2 } from './brain/v2';
import {
  WireHub,
  Wire,
  PROFILES,
  type Profile,
  type Scope,
  type FaultAction,
  type LogEntry,
  type Marker,
  type Violation,
  type AgentOracleKind,
} from './wire';
import { rawToText, wsRawTransport } from './ws-transport';

/**
 * The fake agent server: one `http.Server` + `ws` upgrade on port 0 inside the
 * Playwright worker. The upgrade path selects the profile
 * (`ws://127.0.0.1:<port>/<profile>`), each profile with its own brain
 * instance and state. This class is the test-facing control API; the README of
 * this directory describes the semantics of what it exposes.
 */

/** An agent-initiated request a test asks the agent to send. */
export type AgentRequest =
  | { kind: 'permission'; params: Record<string, unknown> }
  | { kind: 'elicitation'; params: Record<string, unknown> };

export interface FaultsApi {
  /** Delay the response by `ms` (the handler runs). */
  delay(method: string, ms: number, opts?: Scope): void;
  /** Never answer; the handler does not run. */
  hang(method: string, opts?: Scope): void;
  /** Answer with an RPC error; the handler does not run. */
  error(method: string, err: { code: number; message: string }, opts?: Scope): void;
  /** Answer with a canned result; the handler does not run. */
  respond(method: string, result: unknown, opts?: Scope): void;
  /** The handler runs, but the answer is lost. */
  dropResponse(method: string, opts?: Scope): void;
  /** Close all live sockets now, or when a frame with `onMethod` arrives. */
  dropSockets(when: 'now' | { onMethod: string }): void;
  /** Refuse WebSocket upgrades: the server is "down"; test control survives. */
  refuseConnections(on: boolean): void;
}

export interface AgentLogApi {
  /** Every raw frame in and out, as the wire parsed it. */
  entries(): LogEntry[];
  /** App → agent requests with this method, optionally since a marker. */
  count(method: string, since?: Marker): number;
  /** A log position for `count(method, since)` scoping. */
  mark(): Marker;
}

export class FakeAgentServer {
  private readonly hub = new WireHub();
  private readonly http: http.Server;
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly brains = new Map<Profile, FakeAgent>();
  private readonly wires = new Set<Wire>();
  private port = 0;
  private refusing = false;

  private constructor() {
    this.http = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    this.http.on('upgrade', (req, socket, head) => {
      let profile: Profile | null = null;
      try {
        const path = decodeURIComponent(new URL(req.url ?? '/', 'http://e2e').pathname).replace(
          /^\//,
          '',
        ) as Profile;
        profile = PROFILES.includes(path) ? path : null;
      } catch {
        profile = null;
      }
      if (this.refusing || !profile) {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(profile!, ws));
    });
  }

  static async start(): Promise<FakeAgentServer> {
    const server = new FakeAgentServer();
    await new Promise<void>((resolve) => {
      server.http.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.http.address();
    server.port = typeof address === 'object' && address ? address.port : 0;
    server.reset();
    return server;
  }

  // -- URLs -------------------------------------------------------------------

  /** `ws://127.0.0.1:<port>/<profile>`. */
  url(profile: Profile): string {
    return `ws://127.0.0.1:${this.port}/${profile}`;
  }

  // -- brains ------------------------------------------------------------------

  /** Patch a profile's advertised capabilities; applies at the next `initialize`. */
  capabilities(profile: Profile, patch: CapabilityPatch): void {
    this.brain(profile).setCapabilityPatch(patch);
  }

  private brain(profile: Profile): FakeAgent {
    let brain = this.brains.get(profile);
    if (!brain) {
      // `FakeAgentV2` tells `no-list` from `v2` by this URL, so it carries
      // the profile name.
      const url = `mock://e2e-${profile}`;
      brain =
        profile === 'v2' || profile === 'no-list'
          ? new FakeAgentV2(url)
          : new FakeAgentV1(url, profile === 'v1-minimal');
      this.brains.set(profile, brain);
    }
    return brain;
  }

  private onConnection(profile: Profile, ws: WebSocket): void {
    const state = this.hub.register(profile);
    const raw = wsRawTransport(ws);
    const closeRaw = () => {
      try {
        ws.close();
      } catch {
        // already closed
      }
    };
    const dropSocket = () => {
      // Declared by the test (a fault drop): the close is expected.
      state.dropped = true;
      try {
        ws.close(1001, 'test drop');
      } catch {
        // already closed
      }
    };
    const wire = new Wire(state, this.hub, raw.sendRaw, dropSocket, closeRaw);
    this.wires.add(wire);
    // One brain attachment (one peer) per socket.
    this.brain(profile).attach(wire);
    ws.on('message', (data) => {
      wire.onRawFrame(rawToText(data));
    });
    ws.on('close', () => {
      this.wires.delete(wire);
      wire.onSocketClosed('remote');
    });
    ws.on('error', () => {
      /* 'close' follows */
    });
    void raw.closed.then(() => wire.onSocketClosed('dropped'));
  }

  // -- faults --------------------------------------------------------------------

  readonly faults: FaultsApi = {
    delay: (method, ms, opts) => this.addFault(method, { t: 'delay', ms }, opts),
    hang: (method, opts) => this.addFault(method, { t: 'hang' }, opts),
    error: (method, err, opts) => this.addFault(method, { t: 'error', ...err }, opts),
    respond: (method, result, opts) => this.addFault(method, { t: 'respond', result }, opts),
    dropResponse: (method, opts) => this.addFault(method, { t: 'dropResponse' }, opts),
    dropSockets: (when) => {
      if (when === 'now') {
        for (const wire of [...this.wires]) {
          wire.onSocketClosed('dropped');
          wire.close();
        }
        return;
      }
      this.hub.dropOnMethod = when.onMethod;
    },
    refuseConnections: (on) => {
      this.refusing = on;
    },
  };

  private addFault(method: string, action: FaultAction, opts?: Scope): void {
    this.hub.faults.push({ method, action, scope: opts ?? {} });
  }

  // -- pushes and requests -------------------------------------------------------

  /**
   * A `session/update` to every socket that opened the session. Like any live
   * update it is also recorded into the session's history, so a reload replays
   * it (notices excepted).
   */
  push(sessionId: string, update: unknown): void {
    const brain = [...this.brains.entries()]
      .filter(([, b]) => b.hasSession(sessionId))
      .map(([p]) => p)
      .shift();
    if (brain === undefined) return;
    this.brain(brain).push(sessionId, (update ?? {}) as Record<string, unknown>);
  }

  /** An agent-initiated request on the socket that opened the session. */
  async request(sessionId: string, req: AgentRequest): Promise<unknown> {
    const method = req.kind === 'permission' ? 'session/request_permission' : 'elicitation/create';
    const brain = [...this.brains.entries()]
      .filter(([, b]) => b.hasSession(sessionId))
      .map(([p]) => p)
      .shift();
    if (brain === undefined) return null;
    return this.brain(brain).requestFrom(sessionId, method, req.params);
  }

  /** The agent deleted a session behind the app's back. */
  deleteSession(sessionId: string): void {
    for (const brain of this.brains.values()) brain.debugDeleteSession(sessionId);
  }

  /**
   * Control: the agent withdrew every request it has in flight
   * (`$/cancel_request`), as one does when a permission or elicitation
   * becomes moot.
   */
  withdrawRequests(): void {
    for (const wire of [...this.wires]) wire.withdrawAgentRequests();
  }

  /**
   * Control: the agent completed a URL-mode elicitation out of band
   * (`elicitation/complete`), as one does when the user finished in the
   * browser it opened.
   */
  completeElicitation(elicitationId: string): void {
    for (const wire of [...this.wires]) wire.completeElicitation(elicitationId);
  }

  /** A subagent announces a subagent of its own; returns the new session's id. */
  announceGrandchild(childSessionId: string, title: string): string | null {
    for (const brain of this.brains.values()) {
      const id = brain.debugAnnounceGrandchild(childSessionId, title);
      if (id) return id;
    }
    return null;
  }

  /** Script more demo turns into a session's replay history, for long-session specs. */
  appendHistory(sessionId: string, turns: number): void {
    for (const brain of this.brains.values()) brain.debugAppendHistory(sessionId, turns);
  }

  /**
   * Control: from now on the session's usage reports are live-only, never
   * recorded into replay history — a harness that never replays usage. Call
   * before the reports are sent; seeded sessions already recorded theirs.
   */
  usageLiveOnly(sessionId: string): void {
    for (const brain of this.brains.values()) brain.debugUsageLiveOnly(sessionId);
  }

  // -- log -----------------------------------------------------------------------

  readonly log: AgentLogApi = {
    entries: () => [...this.hub.entries],
    count: (method, since) => this.hub.count(method, since),
    mark: () => this.hub.mark(),
  };

  // -- oracles / settled ---------------------------------------------------------

  /** Recorded agent-side oracle violations (rpc-cap, unhandled-rpc, …). */
  violations(): Violation[] {
    return [...this.hub.violations];
  }

  /** Recorded agent-side violations not covered by the allowances. */
  unallowedViolations(): Violation[] {
    return this.hub.unallowed();
  }

  acknowledge(kind: AgentOracleKind, pattern?: RegExp): void {
    this.hub.acknowledge(kind, pattern);
  }

  /** The fixtures' `allow` API mutates this configuration. */
  get oracleConfig() {
    return this.hub.config;
  }

  /** What `settled()` needs. */
  settleStatus(): {
    inFlight: Array<{ socket: string; method: string; params: unknown }>;
    lastFrameT: number;
  } {
    return this.hub.settleStatus();
  }

  /**
   * Close live sockets *without* declaring the closes expected. Only the
   * oracle proof spec uses this, to show the `socket-close` oracle fires.
   */
  forceCloseSockets(): void {
    for (const wire of [...this.wires]) {
      wire.onSocketClosed('remote');
      wire.close();
    }
  }

  /** Debug: how many live wires the server currently tracks. */
  wireCount(): number {
    return this.wires.size;
  }

  // -- lifecycle -----------------------------------------------------------------

  /**
   * Back to a pristine server: closes sockets (an expected close), and wipes
   * brains (sessions and capability patches), faults, the log, violations and
   * allowances. Runs before every test.
   */
  reset(): void {
    for (const wire of [...this.wires]) {
      wire.onSocketClosed('reset');
      wire.close();
    }
    this.wires.clear();
    this.hub.reset();
    this.brains.clear();
    this.refusing = false;
  }

  async close(): Promise<void> {
    this.reset();
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
    // Give in-flight socket close frames a moment to flush.
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
}

export async function startFakeAgentServer(): Promise<FakeAgentServer> {
  return FakeAgentServer.start();
}
