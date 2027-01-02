/**
 * The version-neutral face of an agent connection: what `core/state` is
 * given after negotiation. `AgentAdapter` is the connection (capabilities,
 * event and request streams), `SessionApi` its session operations, and
 * `BaseAdapter` the plumbing both version adapters share. Also here: the wire →
 * model conversions for agent requests and a few payloads that read the same
 * in v1 and v2.
 */
import type {
  AgentCapabilities,
  ConfigOption,
  ContentBlock,
  PendingRequest,
  SessionEvent,
  SessionSummary,
  TaggedSessionEvent,
  ToolCallContent,
  ElicitationRequest,
  PermissionRequest,
} from '../model/types';
import type { JsonRpcId, RpcError } from '../transport/wire';
import { asObject, asString } from './wire-helpers';

export type Unsubscribe = () => void;

/** Some agents put an additional message or error name in the optional RPC data. */
export function rpcErrorDetail(error: RpcError): string | null {
  const data = asObject(error.data);
  return (
    asString(error.data) ??
    asString(data?.message) ??
    asString(data?.errorName) ??
    asString(data?.details)
  );
}

/**
 * Session operations, implemented per version. Methods that return a promise
 * reject with an `RpcError`: from the agent (its error code), or `fatal` if
 * the socket was lost. Ones with a short timeout reject with a non-fatal
 * timeout error; `openWithReplay` and `prompt` have none, since they can take
 * as long as the history or the turn does.
 *
 * Session updates caused by these calls are not part of their results: they
 * arrive on `AgentAdapter.onEvent`. The client never advertises MCP servers,
 * so `session/new` and the open calls always send none.
 */
export interface SessionApi {
  /** Pages through `session/list`; the caller follows `nextCursor`. Entries lacking an id or `cwd` are dropped. */
  list(opts?: {
    cwd?: string;
    cursor?: string;
  }): Promise<{ sessions: SessionSummary[]; nextCursor?: string }>;
  /** `additionalDirectories` is sent by the v2 adapter only; the v1 adapter ignores it. */
  create(opts: { cwd: string; additionalDirectories?: string[] }): Promise<{
    sessionId: string;
    configOptions?: ConfigOption[];
    commands?: import('../model/types').AvailableCommand[];
  }>;
  /**
   * Resume with a full history replay (v2 `session/resume`, v1 `session/load`),
   * for agents with `capabilities.session.resumeWithReplay`. The history comes
   * through `onEvent`, ending in a `replayComplete` event; the result carries
   * the session's current config options and commands, which the caller applies
   * after the replay. `cwd` is mandatory in the protocol, and a session's `cwd`
   * is only known from `session/list`.
   */
  openWithReplay(
    sessionId: string,
    cwd: string,
  ): Promise<{
    configOptions?: ConfigOption[];
    commands?: import('../model/types').AvailableCommand[];
  }>;
  /**
   * Resume without history, for agents with `capabilities.session.resume` but
   * no replay (v1 `session/resume`). The session's earlier transcript is
   * simply unavailable. `replayComplete` is still emitted so callers need not
   * special-case it.
   */
  resumeWithoutReplay(
    sessionId: string,
    cwd: string,
  ): Promise<{
    configOptions?: ConfigOption[];
    commands?: import('../model/types').AvailableCommand[];
  }>;
  /**
   * What the promise means differs by version, so callers must not read it as
   * "the turn ended". v1 resolves when the turn ends, with its `stopReason`. v2
   * resolves when the agent has inserted the prompt, with the user message's id
   * (the matching user message event may arrive before or after that); the
   * turn's progress and end are `activity` events. If the socket drops while this is pending it
   * rejects as `fatal`, and the turn may still be running on the agent.
   */
  prompt(
    sessionId: string,
    content: ContentBlock[],
  ): Promise<{ messageId?: string; stopReason?: string }>;
  /** A notification: no answer, and the turn's end arrives as usual. */
  cancel(sessionId: string): void;
  setConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean,
  ): Promise<{ configOptions?: ConfigOption[] }>;
  /**
   * Set the session's title (`session/set_title`). The response carries the
   * title the agent persisted, which may be a normalised form of the one sent;
   * callers should show that value.
   */
  setTitle(sessionId: string, title: string): Promise<{ title?: string | null }>;
  /**
   * `session/fork` (`capabilities.session.fork`, unstable): copy the
   * session's history into a new, active session, at the position `cursorId`
   * names — a cursor the source session announced that advertises `fork` —
   * or at a point of the agent's choosing without one. The response
   * identifies the new session; its history is not included, so the caller
   * replays it by opening the new session.
   */
  fork(opts: { sessionId: string; cursorId?: string; cwd: string }): Promise<{
    sessionId: string;
    configOptions?: ConfigOption[];
    commands?: import('../model/types').AvailableCommand[];
  }>;
  /**
   * `session/close`: per ACP it stops the session's ongoing and background
   * work, then frees the session on the agent — a stop, not a detach. Nothing
   * sends it: a session the user stops is stopped by `cancel`, and navigation
   * stops nothing (`docs/decisions/navigation-never-closes.md`).
   */
  close(sessionId: string): Promise<void>;
  /** `session/delete`; failures reject. */
  remove(sessionId: string): Promise<void>;
  /** The two cancel calls exist only where `capabilities.toolCancel` (v2). */
  cancelToolCall?(sessionId: string, toolCallId: string): Promise<void>;
  cancelTerminal?(sessionId: string, terminalId: string): Promise<void>;
}

/**
 * An initialized, version-negotiated connection to one agent, owning its
 * `RpcPeer`. Once the socket closes it is finished (`onClose` fires once); a
 * reconnect makes a new adapter. Callback registration returns an unsubscribe.
 */
export interface AgentAdapter {
  readonly version: 1 | 2;
  readonly capabilities: AgentCapabilities;
  readonly agentInfo: { name: string; title?: string; version?: string };
  readonly authMethods: import('../model/types').AuthMethod[];
  readonly sessionApi: SessionApi;
  /**
   * Session events converted from `session/update` notifications (and the
   * vendor child envelope), in wire order and tagged with their session.
   * Updates for any session on the connection arrive here, not only the open one.
   */
  onEvent(cb: (event: TaggedSessionEvent) => void): Unsubscribe;
  /**
   * Permission and elicitation requests. The agent is blocked until the
   * request's `respond` is called, and requests are never timed out.
   */
  onRequest(cb: (request: PendingRequest) => void): Unsubscribe;
  /**
   * The agent withdrew one of its requests (`$/cancel_request`). The peer has
   * already answered it as cancelled; this is for dropping the prompt from the UI.
   */
  onRequestCancelled(cb: (requestId: JsonRpcId) => void): Unsubscribe;
  /** The agent completed a URL-based elicitation (`elicitation/complete`). */
  onElicitationComplete(cb: (elicitationId: string) => void): Unsubscribe;
  /** The socket closed (from either side). */
  onClose(cb: (err: Error | null) => void): Unsubscribe;
  dispose(): void;
}

/** Shared plumbing for both version adapters. */
export abstract class BaseAdapter implements AgentAdapter {
  abstract readonly version: 1 | 2;
  abstract readonly capabilities: AgentCapabilities;
  abstract readonly agentInfo: { name: string; title?: string; version?: string };
  abstract readonly authMethods: import('../model/types').AuthMethod[];
  abstract readonly sessionApi: SessionApi;

  private readonly eventCbs: ((e: TaggedSessionEvent) => void)[] = [];
  private readonly requestCbs: ((r: PendingRequest) => void)[] = [];
  private readonly cancelCbs: ((id: JsonRpcId) => void)[] = [];
  private readonly elicitationCompleteCbs: ((id: string) => void)[] = [];
  private readonly closeCbs: ((err: Error | null) => void)[] = [];
  protected disposed = false;

  onEvent(cb: (event: TaggedSessionEvent) => void): Unsubscribe {
    this.eventCbs.push(cb);
    return () => removeFrom(this.eventCbs, cb);
  }
  onRequest(cb: (request: PendingRequest) => void): Unsubscribe {
    this.requestCbs.push(cb);
    return () => removeFrom(this.requestCbs, cb);
  }
  onRequestCancelled(cb: (requestId: JsonRpcId) => void): Unsubscribe {
    this.cancelCbs.push(cb);
    return () => removeFrom(this.cancelCbs, cb);
  }
  onElicitationComplete(cb: (elicitationId: string) => void): Unsubscribe {
    this.elicitationCompleteCbs.push(cb);
    return () => removeFrom(this.elicitationCompleteCbs, cb);
  }
  onClose(cb: (err: Error | null) => void): Unsubscribe {
    this.closeCbs.push(cb);
    return () => removeFrom(this.closeCbs, cb);
  }

  protected emit(sessionId: string, event: SessionEvent): void {
    for (const cb of this.eventCbs) cb({ sessionId, event });
  }

  protected deliver(request: PendingRequest): void {
    for (const cb of this.requestCbs) cb(request);
  }

  protected notifyCancelled(requestId: JsonRpcId): void {
    for (const cb of this.cancelCbs) cb(requestId);
  }

  protected notifyElicitationComplete(elicitationId: string): void {
    for (const cb of this.elicitationCompleteCbs) cb(elicitationId);
  }

  protected notifyClose(err: Error | null): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const cb of this.closeCbs) cb(err);
  }

  abstract dispose(): void;
}

function removeFrom<T>(list: T[], item: T): void {
  const i = list.indexOf(item);
  if (i >= 0) list.splice(i, 1);
}

/**
 * Normalize a wire permission request. Returns `null` without an options
 * array. The tool call it concerns is `subject` when the agent sent a structured
 * one (v2), else the inline `toolCall` (v1); `toolCallId` is what positions the
 * card at that call. `requestId` is a placeholder for the caller to fill in
 * with the JSON-RPC id.
 */
export function makePermissionRequest(
  params: unknown,
  respond: (outcome: import('../model/types').PermissionOutcome) => void,
): PermissionRequest | null {
  const p = asObject(params);
  if (!p || !Array.isArray(p.options)) return null;
  const sessionId = typeof p.sessionId === 'string' ? p.sessionId : '';
  const options = (p.options as Record<string, unknown>[]).map((o) => ({
    optionId: typeof o?.optionId === 'string' ? o.optionId : '',
    name: typeof o?.name === 'string' ? o.name : 'Unknown',
    kind: typeof o?.kind === 'string' ? o.kind : 'allow_once',
  }));
  const subjectRaw = p.subject;
  const subject =
    subjectRaw && typeof subjectRaw === 'object'
      ? (subjectRaw as { type: string; toolCall?: { toolCallId?: unknown } })
      : null;
  const toolCallId =
    subject?.type === 'tool_call' && typeof subject.toolCall?.toolCallId === 'string'
      ? subject.toolCall.toolCallId
      : typeof p.toolCallId === 'string'
        ? p.toolCallId
        : null;
  return {
    kind: 'permission',
    requestId: -1, // filled in by the caller
    sessionId,
    title: typeof p.title === 'string' ? p.title : 'Permission request',
    description: typeof p.description === 'string' ? p.description : null,
    options,
    subject: subject ?? (p.toolCall ? { type: 'tool_call', toolCall: p.toolCall } : null),
    toolCallId,
    respond: (outcome) => respond(outcome),
  };
}

/**
 * Normalize a wire elicitation request (form or URL mode). Returns `null`
 * without a message. Per-field `required` is always `false` here; which fields
 * are required is the request's `requiredFields`.
 */
export function makeElicitationRequest(
  params: unknown,
  respond: (
    action:
      | { action: 'accept'; content: Record<string, unknown> }
      | { action: 'decline' }
      | { action: 'cancel' },
  ) => void,
): ElicitationRequest | null {
  const p = asObject(params);
  if (!p || typeof p.message !== 'string') return null;
  const schema =
    p.requestedSchema && typeof p.requestedSchema === 'object'
      ? (p.requestedSchema as Record<string, unknown>)
      : null;
  const fields = schema
    ? Object.entries(asObject(schema.properties) ?? {}).map(([name, raw]) =>
        normalizeElicitationField(name, raw as Record<string, unknown>),
      )
    : [];
  const required = schema && Array.isArray(schema.required) ? (schema.required as string[]) : [];
  return {
    kind: 'elicitation',
    requestId: -1,
    sessionId: typeof p.sessionId === 'string' ? p.sessionId : '',
    mode: typeof p.mode === 'string' ? p.mode : 'form',
    message: p.message,
    elicitationId: typeof p.elicitationId === 'string' ? p.elicitationId : null,
    url: typeof p.url === 'string' ? p.url : null,
    fields,
    requiredFields: required,
    respond: (action) => respond(action),
  };
}

function normalizeElicitationField(
  name: string,
  raw: Record<string, unknown>,
): import('../model/types').ElicitationField {
  const oneOf = Array.isArray(raw?.oneOf)
    ? (raw.oneOf as Record<string, unknown>[]).map((o) => ({
        const: typeof o?.const === 'string' ? o.const : '',
        title: typeof o?.title === 'string' ? o.title : (o?.const as string),
        description: typeof o?.description === 'string' ? o.description : null,
      }))
    : undefined;
  const items =
    raw?.items && typeof raw.items === 'object'
      ? (raw.items as Record<string, unknown>)
      : undefined;
  const itemOptions = Array.isArray(items?.anyOf)
    ? ((items as Record<string, unknown>).anyOf as Record<string, unknown>[]).map((o) => ({
        const: typeof o?.const === 'string' ? o.const : '',
        title: typeof o?.title === 'string' ? o.title : (o?.const as string),
        description: typeof o?.description === 'string' ? o.description : null,
      }))
    : undefined;
  return {
    name,
    title: typeof raw?.title === 'string' ? raw.title : null,
    description: typeof raw?.description === 'string' ? raw.description : null,
    type: typeof raw?.type === 'string' ? raw.type : 'string',
    required: false,
    enumValues: Array.isArray(raw?.enum) ? raw.enum : undefined,
    enumOptions: oneOf,
    multiSelect:
      items && (Array.isArray(items.enum) || itemOptions)
        ? { values: Array.isArray(items.enum) ? items.enum : undefined, options: itemOptions }
        : undefined,
    minimum: typeof raw?.minimum === 'number' ? raw.minimum : null,
    maximum: typeof raw?.maximum === 'number' ? raw.maximum : null,
    minLength: typeof raw?.minLength === 'number' ? raw.minLength : null,
    maxLength: typeof raw?.maxLength === 'number' ? raw.maxLength : null,
    pattern: typeof raw?.pattern === 'string' ? raw.pattern : null,
    format: typeof raw?.format === 'string' ? raw.format : null,
    default: raw?.default,
  };
}

/** Content helpers shared by adapters: keep objects, drop anything else. */
export function toContentBlocks(raw: unknown): ContentBlock[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((b): b is ContentBlock => b !== null && typeof b === 'object');
}

export function toToolCallContent(raw: unknown): ToolCallContent[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((b): b is ToolCallContent => b !== null && typeof b === 'object');
}

export function toSessions(raw: unknown): SessionSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((s): SessionSummary | null => {
      const o = s as Record<string, unknown>;
      if (typeof o?.sessionId !== 'string' || typeof o?.cwd !== 'string') return null;
      return {
        sessionId: o.sessionId,
        cwd: o.cwd,
        title: typeof o.title === 'string' ? o.title : null,
        updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : null,
      };
    })
    .filter((s): s is SessionSummary => s !== null);
}
