import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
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
import { DEFAULT_TICKET_EXCHANGE } from '../../src/app/core/acp/transport/ticket-transport';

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
  error(method: string, err: { code: number; message: string; data?: unknown }, opts?: Scope): void;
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

/**
 * A ticket exchange, mirroring acp-demux's rules: a
 * `POST <profile-path>/ticket` with the key as HTTP Basic buys a single-use,
 * 15-second ticket, which an upgrade must present as the `acp-ticket.<value>`
 * subprotocol — and which the server echoes, without which a browser fails
 * the handshake. The username is ignored, as the real server's default does.
 * The names are acp-demux's until `rename` changes them, as another server
 * speaking the same exchange would. The state is one book for the whole
 * server (the real server has one agent behind one path), reset with the
 * server.
 */
export interface TicketsApi {
  /** Require this key for the ticket endpoint and a ticketed upgrade. */
  require(key: string): void;
  /** Accept this bearer token: the server's authenticator validating a minted token. */
  bearer(token: string): void;
  /**
   * Accept any token this server's minter has served: the authenticator
   * validating its own minter's tokens, for mints whose value a test cannot
   * name beforehand (the JWT shape answers a fresh token each time).
   */
  bearerMinted(): void;
  /** The ticket endpoint answers 403 (origin not allowed). */
  refuseOrigin(): void;
  /** Issue tickets but never echo the subprotocol: a backend that does not speak the exchange. */
  silentUpgrade(): void;
  /**
   * Speak the exchange under other names: the endpoint's path under the
   * profile's, the dotted path of the ticket in the JSON answer, and the
   * subprotocol prefix. Any left out keeps acp-demux's.
   */
  rename(names: { endpoint?: string; field?: string; subprotocol?: string }): void;
  /** Tickets issued so far. */
  issued(): number;
  /** Tickets redeemed by an upgrade so far. */
  redeemed(): number;
  /** Ticket exchanges attempted so far, issued or refused (preflights excluded). */
  attempts(): number;
}

/**
 * The shapes the minter can answer: the standard OAuth one; a non-standard
 * nesting the advanced paths exist to read (`nested`); a token-less one
 * (`tokenless`, the malformed answer); a JWT that states its expiry in its
 * own claims and nowhere else (`jwt`, `expiresIn` seconds ahead); and a
 * bare token that states no lifetime at all (`bare`) — the two the app's
 * lifetime chain reads after the answer states none.
 */
type TokenMintShape = 'standard' | 'nested' | 'tokenless' | 'jwt' | 'bare';

/**
 * The corp-style token minter, mirroring what a token-endpoint connection
 * points at: a URL the browser signs in to (here: a request of the minter's
 * method is a signed-in one, `refuse()` excepted; any other method is
 * answered 405, the way a standard minter answers a GET) whose answer
 * carries a bearer token the ticket endpoint accepts (`tickets.bearer`).
 * The first mint sets a session cookie and every later mint demands it
 * back, so a mint that arrives without the browser's credentials is
 * answered as refused — the way the real endpoint would answer a request
 * that carried no sign-in.
 */
export interface TokensApi {
  /**
   * Serve these tokens in order (the last repeats); `expiresIn` seconds is
   * the stated lifetime, and `method` is the one request the minter
   * answers: `post` (the default, the OAuth token endpoint's method) or
   * `get`, which refuses POST with 405.
   */
  serve(
    tokens: string[],
    options?: { expiresIn?: number; shape?: TokenMintShape; method?: 'get' | 'post' },
  ): void;
  /** Answer 401: the browser is not signed in. */
  refuse(): void;
  /** Mints so far, refused ones included. */
  issued(): number;
  /** The headers the last mint request carried (names lower-cased); null before one. */
  lastHeaders(): Record<string, string> | null;
}

/** The minter's configured state; null while no test has turned it on. */
interface MintState {
  tokens: string[];
  expiresIn: number;
  shape: TokenMintShape;
  /** The one request the minter answers; any other is a 405. */
  method: 'get' | 'post';
  refused: boolean;
  count: number;
}

/** Single-use, 15-second tickets bound to the profile path they were issued for. */
class TicketBook {
  issued = 0;
  redeemed = 0;
  private readonly live = new Map<string, { profile: Profile; expiresAt: number }>();

  issue(profile: Profile): string {
    const value = randomUUID();
    this.live.set(value, { profile, expiresAt: Date.now() + 15_000 });
    this.issued += 1;
    return value;
  }

  /** Single use: the first presentation deletes the ticket, a second is refused. */
  redeem(profile: Profile, value: string): boolean {
    const entry = this.live.get(value);
    if (!entry || entry.profile !== profile || Date.now() > entry.expiresAt) return false;
    this.live.delete(value);
    this.redeemed += 1;
    return true;
  }

  reset(): void {
    this.live.clear();
    this.issued = 0;
    this.redeemed = 0;
  }
}

/** The profile an upgrade's path selects, or null when it selects none. */
function profileOf(req: IncomingMessage): Profile | null {
  try {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://e2e').pathname).replace(
      /^\//,
      '',
    ) as Profile;
    return PROFILES.includes(path) ? path : null;
  } catch {
    return null;
  }
}

/** The profile a ticket request's path (`/<profile>/<endpoint>`) selects, or null. */
function ticketProfileOf(req: IncomingMessage, endpoint: string): Profile | null {
  try {
    const [, profile, ...rest] = new URL(req.url ?? '/', 'http://e2e').pathname.split('/');
    if (rest.join('/') !== endpoint) return null;
    return PROFILES.includes(profile as Profile) ? (profile as Profile) : null;
  } catch {
    return null;
  }
}

/** A JSON answer carrying `ticket` at a dotted path: `data.id` is `{ data: { id: ticket } }`. */
function ticketAnswer(field: string, ticket: string): Record<string, unknown> {
  const nested = field
    .split('.')
    .reduceRight<unknown>((inner, key) => ({ [key]: inner }), ticket) as Record<string, unknown>;
  return { ...nested, expiresIn: 15 };
}

/** The names a ticket exchange is spoken under; acp-demux's by default. */
interface TicketNames {
  endpoint: string;
  field: string;
  subprotocol: string;
}

function defaultTicketNames(): TicketNames {
  return {
    endpoint: 'ticket',
    field: 'ticket',
    subprotocol: DEFAULT_TICKET_EXCHANGE.ticketSubprotocol,
  };
}

/** The profile a mint request's path (`/<profile>/token`) selects, or null. */
function tokenProfileOf(req: IncomingMessage): Profile | null {
  try {
    const match = /^\/([^/]+)\/token$/.exec(new URL(req.url ?? '/', 'http://e2e').pathname);
    const profile = match?.[1] as Profile | undefined;
    return profile && PROFILES.includes(profile) ? profile : null;
  } catch {
    return null;
  }
}

/** The Sec-WebSocket-Protocol values an upgrade offers, split per line. */
function subprotocolsOf(req: IncomingMessage): string[] {
  const header = req.headers['sec-websocket-protocol'];
  const lines: string[] = Array.isArray(header) ? header : header === undefined ? [] : [header];
  return lines.flatMap((line) => line.split(',').map((value: string) => value.trim()));
}

/** Answer a plain-HTTP status and destroy the socket: a refused upgrade. */
function respondAndDestroy(socket: Duplex, status: number, message: string): void {
  const body = message + '\n';
  socket.write(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? 'Error'}\r\n` +
      'Content-Type: text/plain\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Connection: close\r\n\r\n' +
      body,
  );
  socket.destroy();
}

export class FakeAgentServer {
  private readonly hub = new WireHub();
  private readonly http: http.Server;
  /**
   * Echoes a redeemed ticket's subprotocol, as the real server does, so a
   * browser's handshake completes. Off (`tickets.silentUpgrade()`) it models a
   * backend that does not speak the exchange: the ticket is issued but the
   * handshake does not echo it.
   */
  private readonly wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => {
      if (!this.echoTickets) return false;
      for (const protocol of protocols) {
        if (protocol.startsWith(this.ticketNames.subprotocol)) return protocol;
      }
      return false;
    },
  });
  private readonly brains = new Map<Profile, FakeAgent>();
  private readonly wires = new Set<Wire>();
  /** The single-use ticket store behind `tickets`. */
  private readonly book = new TicketBook();
  private port = 0;
  private refusing = false;
  /** The key the ticket endpoint demands; null when the server wants none. */
  private ticketKey: string | null = null;
  /** The bearer token the ticket endpoint accepts; null when the server wants none. */
  private ticketBearer: string | null = null;
  /** The ticket endpoint accepts any served token (`tickets.bearerMinted`). */
  private acceptMintedTokens = false;
  /** Every token the minter has served, for `acceptMintedTokens` to validate. */
  private mintedTokens = new Set<string>();
  /** The headers the last mint request carried. */
  private lastMintHeaders: Record<string, string> | null = null;
  private refuseTicketOrigin = false;
  private echoTickets = true;
  /** The names the exchange is spoken under (`tickets.rename`). */
  private ticketNames: TicketNames = defaultTicketNames();
  /** POSTs to the ticket endpoint so far, whatever they answered. */
  private ticketAttempts = 0;
  /** The token minter; null until a test configures it (`tokens`). */
  private mint: MintState | null = null;

  private constructor() {
    this.http = http.createServer((req, res) => this.onHttpRequest(req, res));
    this.http.on('upgrade', (req, socket, head) => {
      const profile = profileOf(req);
      if (this.refusing || !profile) {
        socket.destroy();
        return;
      }
      // A ticketed server refuses a plain upgrade: a browser cannot send the
      // header a credential would need, so no ticket means no socket.
      if (this.ticketed() && !this.redeemUpgradeTicket(req, profile)) {
        respondAndDestroy(socket, 401, 'ticket required');
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(profile, ws));
    });
  }

  /** The plain-HTTP half of the server: the ticket endpoint, the minter, 404 otherwise. */
  private onHttpRequest(req: IncomingMessage, res: http.ServerResponse): void {
    const profile = ticketProfileOf(req, this.ticketNames.endpoint);
    if (profile && this.ticketed()) {
      this.onTicketRequest(req, res, profile);
      return;
    }
    if (tokenProfileOf(req) && this.mint) {
      this.onMintRequest(req, res);
      return;
    }
    res.writeHead(404);
    res.end();
  }

  /** The server demands a ticketed socket: a credential is configured. */
  private ticketed(): boolean {
    return this.ticketKey !== null || this.ticketBearer !== null || this.acceptMintedTokens;
  }

  /** `POST <profile-path>/<endpoint>`: CORS, then the credential, then one ticket. */
  private onTicketRequest(req: IncomingMessage, res: http.ServerResponse, profile: Profile): void {
    this.cors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    this.ticketAttempts += 1;
    const origin = req.headers.origin;
    if (this.refuseTicketOrigin || typeof origin !== 'string') {
      res.writeHead(403);
      res.end('origin not allowed\n');
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end('POST required\n');
      return;
    }
    if (!this.acceptsTicketCredential(req)) {
      res.writeHead(401);
      res.end('Unauthorized\n');
      return;
    }
    const ticket = this.book.issue(profile);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ticketAnswer(this.ticketNames.field, ticket)));
  }

  /**
   * The ticket endpoint accepts the configured credential: the key as Basic,
   * the minted token as Bearer — either when both are configured. With
   * `bearerMinted()` any token this server's minter served is accepted.
   */
  private acceptsTicketCredential(req: IncomingMessage): boolean {
    if (this.ticketKey !== null && this.checkBasic(req)) return true;
    if (this.ticketBearer !== null && this.checkBearer(req)) return true;
    if (this.acceptMintedTokens) {
      const header = req.headers.authorization;
      if (
        typeof header === 'string' &&
        header.startsWith('Bearer ') &&
        this.mintedTokens.has(header.slice('Bearer '.length).trim())
      )
        return true;
    }
    return this.ticketKey === null && this.ticketBearer === null && !this.acceptMintedTokens;
  }

  /** The Authorization header carries the key as its Basic password. */
  private checkBasic(req: IncomingMessage): boolean {
    const header = req.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Basic ')) return false;
    let decoded: string;
    try {
      decoded = Buffer.from(header.slice('Basic '.length).trim(), 'base64').toString('utf8');
    } catch {
      return false;
    }
    const separator = decoded.indexOf(':');
    if (separator < 0) return false;
    return decoded.slice(separator + 1) === this.ticketKey;
  }

  /** The Authorization header carries the accepted token as its Bearer value. */
  private checkBearer(req: IncomingMessage): boolean {
    const header = req.headers.authorization;
    return (
      typeof header === 'string' &&
      header.startsWith('Bearer ') &&
      header.slice('Bearer '.length).trim() === this.ticketBearer
    );
  }

  /** `POST <profile-path>/token`: CORS with credentials, the session cookie, then the token. */
  private onMintRequest(req: IncomingMessage, res: http.ServerResponse): void {
    this.cors(req, res);
    // The browser can only carry the sign-in (a cookie, a Kerberos header)
    // when the fetch sends its credentials, so the minter answers with
    // `Allow-Credentials` — and checks that the second mint brings back the
    // cookie the first one set.
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const state = this.mint;
    if (!state) return;
    // The OAuth token endpoint's method (RFC 6749 §3.2): the minter answers
    // the one it is configured for, and refuses any other the way a
    // standard minter refuses a GET.
    const expected = state.method === 'get' ? 'GET' : 'POST';
    if (req.method !== expected) {
      res.writeHead(405);
      res.end(`${expected} required\n`);
      return;
    }
    this.lastMintHeaders = { ...req.headers } as Record<string, string>;
    state.count += 1;
    if (state.refused) {
      res.writeHead(401);
      res.end('not signed in\n');
      return;
    }
    if (state.count > 1 && !/(?:^|;\s*)amc-mint=1/.test(req.headers.cookie ?? '')) {
      res.writeHead(401);
      res.end('no session cookie\n');
      return;
    }
    const served = state.tokens[Math.min(state.count - 1, state.tokens.length - 1)] ?? '';
    const body = this.mintBody(state, served);
    // The body's token — not the served input — is what the app will present.
    const nested = body.data as { accessToken?: unknown } | undefined;
    const token = [body.access_token, nested?.accessToken].find(
      (value): value is string => typeof value === 'string',
    );
    if (token) this.mintedTokens.add(token);
    res.setHeader('Set-Cookie', 'amc-mint=1; Path=/');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  /** The minter's answer in the configured shape; `expiresIn` seconds is the stated (or JWT-claimed) lifetime. */
  private mintBody(state: MintState, token: string): Record<string, unknown> {
    if (state.shape === 'nested') return { data: { accessToken: token, ttl: state.expiresIn } };
    if (state.shape === 'tokenless') return { ok: true };
    if (state.shape === 'jwt') {
      const encode = (claims: object) => Buffer.from(JSON.stringify(claims)).toString('base64url');
      const exp = Math.floor(Date.now() / 1000) + state.expiresIn;
      return { access_token: `${encode({ alg: 'none' })}.${encode({ exp })}.jwt` };
    }
    if (state.shape === 'bare') return { access_token: token };
    return { access_token: token, expires_in: state.expiresIn };
  }

  /** CORS for the ticket exchange: the app's page origin is allowed. */
  private cors(req: IncomingMessage, res: http.ServerResponse): void {
    const origin = req.headers.origin;
    if (typeof origin !== 'string') return;
    res.setHeader('Access-Control-Allow-Origin', origin);
    // The preflight names the headers the real request will carry; a server
    // that accepts them answers with exactly those, so the mint's configured
    // headers pass it like the ticket's always did.
    const requested = req.headers['access-control-request-headers'];
    res.setHeader(
      'Access-Control-Allow-Headers',
      typeof requested === 'string' && requested ? requested : 'Authorization, Content-Type',
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }

  /** Redeem the ticket an upgrade presents as its subprotocol. */
  private redeemUpgradeTicket(req: IncomingMessage, profile: Profile): boolean {
    const offered = subprotocolsOf(req);
    const prefix = this.ticketNames.subprotocol;
    const entry = offered.find((protocol) => protocol.startsWith(prefix));
    if (!entry) return false;
    // `silentUpgrade`: a backend that does not speak the exchange does not
    // look at the subprotocol at all — the upgrade is accepted, the ticket
    // unconsumed.
    if (!this.echoTickets) return true;
    return this.book.redeem(profile, entry.slice(prefix.length));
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

  /**
   * The server's plain-http origin: where the app's ticket exchange and the
   * token mint go (`http://127.0.0.1:<port>`). The off-origin oracle exempts
   * it, as it exempts the sockets: all of it is the agent transport.
   */
  origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** `http://127.0.0.1:<port>/<profile>/token`: the minter's URL, as a seeded connection's token endpoint. */
  tokenUrl(profile: Profile): string {
    return `http://127.0.0.1:${this.port}/${profile}/token`;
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

  /** The ticket exchange: `require` or `bearer` turns it on (see `TicketsApi`). */
  readonly tickets: TicketsApi = {
    require: (key) => {
      this.ticketKey = key;
    },
    bearer: (token) => {
      this.ticketBearer = token;
    },
    bearerMinted: () => {
      this.acceptMintedTokens = true;
    },
    refuseOrigin: () => {
      this.refuseTicketOrigin = true;
    },
    silentUpgrade: () => {
      this.echoTickets = false;
    },
    rename: (names) => {
      this.ticketNames = { ...defaultTicketNames(), ...names };
    },
    issued: () => this.book.issued,
    redeemed: () => this.book.redeemed,
    attempts: () => this.ticketAttempts,
  };

  /** The corp-style token minter a token-endpoint connection points at (see `TokensApi`). */
  readonly tokens: TokensApi = {
    serve: (tokens, options) => {
      this.mint = {
        tokens,
        expiresIn: options?.expiresIn ?? 3600,
        shape: options?.shape ?? 'standard',
        method: options?.method ?? 'post',
        refused: false,
        count: 0,
      };
    },
    refuse: () => {
      this.mint = {
        tokens: [],
        expiresIn: 3600,
        shape: 'standard',
        method: 'post',
        refused: true,
        count: 0,
      };
    },
    issued: () => this.mint?.count ?? 0,
    lastHeaders: () => this.lastMintHeaders,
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

  /** A subagent's foreground work is waiting on a request. */
  childRequiresInput(childSessionId: string): void {
    for (const brain of this.brains.values()) brain.debugChildRequiresInput(childSessionId);
  }

  /** Script more demo turns into a session's replay history, for long-session specs. */
  appendHistory(sessionId: string, turns: number): void {
    for (const brain of this.brains.values()) brain.debugAppendHistory(sessionId, turns);
  }

  /**
   * Seed more listed sessions into a profile's brain (rows with no turns;
   * see `FakeAgent.debugAddSessions`), before the app connects or after.
   */
  addSessions(
    profile: Profile,
    sessions: { cwd: string; title: string; minutesAgo?: number }[],
  ): void {
    this.brain(profile).debugAddSessions(sessions);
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
    this.ticketKey = null;
    this.ticketBearer = null;
    this.acceptMintedTokens = false;
    this.mintedTokens.clear();
    this.refuseTicketOrigin = false;
    this.echoTickets = true;
    this.ticketNames = defaultTicketNames();
    this.ticketAttempts = 0;
    this.mint = null;
    this.lastMintHeaders = null;
    this.book.reset();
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
