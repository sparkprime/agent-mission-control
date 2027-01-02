/**
 * The ACP v1 adapter. v1 already uses the unified `session/update`
 * notification, so most updates pass through close to unchanged. What it lacks
 * is what v2 added, and this file reconstructs each missing piece so that
 * the model looks as if v2 had been spoken. In the order you meet them:
 *
 * - message ids: `messageIdFor`
 * - the plan's id: `plan` in `translateUpdate`
 * - `modes`/`session/set_mode` as a config option: `configOptionsFor`
 * - config option `id`/`group` naming: `normalizeV1ConfigOptions`
 * - diffs as before/after text: `normalizeV1ToolContent`
 * - the replay boundary: `openWithReplay`, `resumeWithoutReplay`
 * - the session's activity (running, waiting on a permission, idle): `prompt`
 *   and `handlePermission`
 * - permission requests carrying the tool call inline: `handlePermission`
 *
 * Capabilities that v1 cannot express are fixed off in `normalizeV1Capabilities`:
 * prompts during active work (`queuedPrompts`), cancelling a single tool call or
 * terminal, and fork. There are no terminal entities: the client advertises no
 * terminal capability, so terminal output arrives as text in a tool call's
 * content or raw output.
 *
 * **What a v1 client can and cannot know.** v1 has no notification for
 * whether a session is busy, so `activity` is synthesised from what this
 * adapter itself sees: `running` for a prompt it sent until the response ends
 * the turn, `requires_action` while a permission it was asked is pending. A
 * prompt whose request dies with the socket reports `unknown` — the turn may
 * still be running on the agent, and v1 has no way to ask; an agent-side
 * error never started a turn, so there it is `idle`. Beyond that, a session
 * that was already running when the client attached (a second tab, a reload,
 * a reconnect) is the state layer's to infer from live updates
 * (`core/state/connection-runtime.ts`); v2's `state_update` is the protocol's
 * own answer. All of these guesses, and where they fail, are listed in
 * `docs/decisions/v1-session-state.md`.
 *
 * Whether an agent echoes the user's own prompt back as `user_message_chunk`
 * during a live turn varies by agent; this adapter emits an echo like any
 * message, and `core/state` reconciles it with the message the composer
 * inserted locally.
 */
import type {
  AgentCapabilities,
  AuthMethod,
  AvailableCommand,
  ConfigOption,
  ContentBlock,
  MessageRole,
  SessionEvent,
  ToolCallContent,
} from '../model/types';
import type { RpcPeer } from '../transport/rpc-peer';
import { RpcError, type JsonRpcId } from '../transport/wire';
import {
  BaseAdapter,
  makeElicitationRequest,
  makePermissionRequest,
  toContentBlocks,
  toSessions,
  toToolCallContent,
  type SessionApi,
} from './agent';
import { asArray, asObject, asString, normalizeAuthMethods, type W } from './wire-helpers';
import { CHILD_UPDATE_METHOD, normalizeSubagentUpdate, parseChildEnvelope } from './subagents';

const SHORT_TIMEOUT_MS = 30_000;

/**
 * v1 names an option's id `id` and a group's id `group`; the model says
 * `configId` and `groupId`. An option's `type` defaults to `select`, and
 * options whose first entry has a `group` are read as groups.
 */
function normalizeV1ConfigOptions(raw: unknown): ConfigOption[] {
  return asArray(raw)
    .map((entry) => {
      const o = asObject(entry);
      if (!o || typeof o.id !== 'string') return null;
      const type = typeof o.type === 'string' ? o.type : 'select';
      const option: ConfigOption = {
        configId: o.id,
        name: asString(o.name) ?? o.id,
        description: asString(o.description),
        category: asString(o.category),
        type,
        currentValue:
          type === 'boolean'
            ? o.currentValue === true
              ? true
              : o.currentValue === false
                ? false
                : null
            : asString(o.currentValue),
        raw: o,
      };
      if (Array.isArray(o.options)) {
        const options = o.options.map((opt: unknown) => {
          const oo = asObject(opt);
          return {
            value: asString(oo?.value) ?? '',
            name: asString(oo?.name) ?? '',
            description: asString(oo?.description),
          };
        });
        const groups = asArray(o.options)
          .map((g) => {
            const go = asObject(g);
            if (!go || typeof go.group !== 'string') return null;
            return {
              groupId: go.group,
              name: asString(go.name) ?? go.group,
              options: asArray(go.options).map((opt: unknown) => {
                const oo = asObject(opt);
                return {
                  value: asString(oo?.value) ?? '',
                  name: asString(oo?.name) ?? '',
                  description: asString(oo?.description),
                };
              }),
            };
          })
          .filter(
            (
              g,
            ): g is {
              groupId: string;
              name: string;
              options: { value: string; name: string; description: string | null }[];
            } => g !== null,
          );
        const first = asObject(o.options[0]);
        option.options = first?.group !== undefined ? groups : options;
      }
      return option;
    })
    .filter((o): o is ConfigOption => o !== null);
}

function normalizeV1Commands(raw: unknown): AvailableCommand[] {
  return asArray(raw)
    .map((entry): AvailableCommand | null => {
      const o = asObject(entry);
      if (!o || typeof o.name !== 'string') return null;
      const input = asObject(o.input);
      return {
        name: o.name,
        description: asString(o.description) ?? '',
        input: input ? { hint: asString(input.hint) } : null,
      } satisfies AvailableCommand;
    })
    .filter((c): c is AvailableCommand => c !== null);
}

/**
 * Reads the `initialize` response. In v1 an optional method is supported when
 * its capability object is present (`sessionCapabilities.list` and friends);
 * `loadSession` is a plain boolean and means replay is available. `title` is
 * v1's unstable `sessionCapabilities.title`.
 */
function normalizeV1Capabilities(response: W): AgentCapabilities {
  const caps = asObject(response.agentCapabilities);
  const prompt = asObject(caps?.promptCapabilities);
  const mcp = asObject(caps?.mcpCapabilities);
  const session = asObject(caps?.sessionCapabilities);
  return {
    protocolVersion: 1,
    agent: {
      name: asString(asObject(response.agentInfo)?.name) ?? 'unknown agent',
      version: asString(asObject(response.agentInfo)?.version) ?? undefined,
    },
    authMethods: normalizeAuthMethods(response.authMethods),
    session: {
      list: session?.list != null,
      resumeWithReplay: caps?.loadSession === true,
      resume: session?.resume != null,
      close: session?.close != null,
      delete: session?.delete != null,
      fork: session?.fork != null,
      title: session?.title != null,
      additionalDirectories: session?.additionalDirectories != null,
    },
    prompt: {
      image: prompt?.image === true,
      audio: prompt?.audio === true,
      embeddedContext: prompt?.embeddedContext === true,
    },
    mcp: { http: mcp?.http === true, sse: mcp?.sse === true },
    queuedPrompts: false,
    toolCancel: false,
  };
}

/** Per-session state: the counters for synthesised message ids, and the mode state to merge into config options. */
interface V1SessionState {
  turns: number;
  agentCount: number;
  thoughtCount: number;
  lastRole: MessageRole | null;
  lastSyntheticId: string | null;
  afterTool: boolean;
  modes: { id: string; name: string; description?: string | null }[] | null;
  currentModeId: string | null;
  configOptions: ConfigOption[] | null;
}

interface ModesState {
  currentModeId: string | null;
  availableModes: { id: string; name: string; description?: string | null }[];
}

export class V1Adapter extends BaseAdapter {
  readonly version = 1 as const;
  readonly capabilities: AgentCapabilities;
  readonly agentInfo: { name: string; title?: string; version?: string };
  readonly authMethods: AuthMethod[];
  readonly sessionApi: SessionApi;

  private readonly peer: RpcPeer;
  private readonly sessions = new Map<string, V1SessionState>();
  private readonly turnInFlight = new Set<string>();

  constructor(peer: RpcPeer, initializeResponse: W) {
    super();
    this.peer = peer;
    this.capabilities = normalizeV1Capabilities(initializeResponse);
    this.agentInfo = this.capabilities.agent;
    this.authMethods = this.capabilities.authMethods;
    this.sessionApi = this.makeSessionApi();

    peer.onNotification('session/update', (params) => this.onSessionUpdate(params));
    this.attachChildEnvelope();
    peer.onNotification('elicitation/complete', (params) => {
      const id = asString(asObject(params)?.elicitationId);
      if (id) this.notifyElicitationComplete(id);
    });
    peer.onRequest('session/request_permission', (params, id) => this.handlePermission(params, id));
    peer.onRequest('elicitation/create', (params, id) => this.handleElicitation(params, id));
    peer.onRequestCancelled((id) => this.notifyCancelled(id));
    peer.onClose((err) => this.notifyClose(err));
  }

  dispose(): void {
    this.notifyClose(null);
    this.peer.dispose();
  }

  private state(sessionId: string): V1SessionState {
    let s = this.sessions.get(sessionId);
    if (!s) {
      s = {
        turns: 0,
        agentCount: 0,
        thoughtCount: 0,
        lastRole: null,
        lastSyntheticId: null,
        afterTool: false,
        modes: null,
        currentModeId: null,
        configOptions: null,
      };
      this.sessions.set(sessionId, s);
    }
    return s;
  }

  // -- wire → events ------------------------------------------------------

  private onSessionUpdate(params: unknown): void {
    const p = asObject(params);
    const sessionId = asString(p?.sessionId);
    const update = asObject(p?.update);
    if (!sessionId || !update) return;
    const event = this.translateUpdate(sessionId, update);
    if (event) this.emit(sessionId, event);
  }

  /**
   * The vendor child-session envelope (see `subagents.ts`): a `status` becomes
   * a subagent patch on the parent; an `update` also yields the ordinary session
   * update, re-tagged with the child's session id. Every frame names the parent,
   * so the patch is re-asserted each time; the registry ignores one that
   * changes nothing.
   */
  private attachChildEnvelope(): void {
    this.peer.onNotification(CHILD_UPDATE_METHOD, (params) => {
      const parsed = parseChildEnvelope(params);
      if (!parsed) return;
      if (parsed.kind === 'status') {
        const raw: W = { sessionId: parsed.childSessionId };
        if (parsed.title !== undefined && parsed.title !== null) raw.title = parsed.title;
        if (parsed.state) raw.state = parsed.state as unknown as W;
        const patch = normalizeSubagentUpdate(raw, 'extension');
        if (patch) {
          this.emit(parsed.parentSessionId, {
            t: 'subagent',
            parentSessionId: parsed.parentSessionId,
            patch,
          });
        }
        return;
      }
      const raw: W = { sessionId: parsed.childSessionId };
      if (parsed.title !== undefined && parsed.title !== null) raw.title = parsed.title;
      const patch = normalizeSubagentUpdate(raw, 'extension');
      if (patch) {
        this.emit(parsed.parentSessionId, {
          t: 'subagent',
          parentSessionId: parsed.parentSessionId,
          patch,
        });
      }
      const event = this.translateUpdate(parsed.childSessionId, parsed.update);
      if (event) this.emit(parsed.childSessionId, event);
    });
  }

  private translateUpdate(sessionId: string, update: W): SessionEvent | null {
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const role: MessageRole =
          update.sessionUpdate === 'user_message_chunk'
            ? 'user'
            : update.sessionUpdate === 'agent_message_chunk'
              ? 'agent'
              : 'thought';
        const content = update.content as ContentBlock | undefined;
        if (!content || typeof content !== 'object') return null;
        const id = this.messageIdFor(sessionId, role, asString(update.messageId));
        return { t: 'message', role, id, append: [content] };
      }
      case 'tool_call':
      case 'tool_call_update':
        return this.toolEvent(sessionId, update);
      case 'plan': {
        // v1 `plan` has no id and replaces the whole plan: it is always plan "default".
        const entries = asArray(update.entries).map((e) => {
          const eo = asObject(e);
          return {
            content: asString(eo?.content) ?? '',
            priority: asString(eo?.priority) ?? 'medium',
            status: asString(eo?.status) ?? 'pending',
          };
        });
        return { t: 'plan', id: 'default', plan: { entries } };
      }
      case 'plan_update': {
        const plan = asObject(update.plan);
        const planId = asString(plan?.planId);
        if (!planId || !plan) return null;
        if (plan.type === 'markdown') {
          return {
            t: 'plan',
            id: planId,
            plan: {
              entries: null,
              markdown: asString(plan.content) ?? '',
              path: asString(plan.path),
            },
          };
        }
        const entries = asArray(plan.entries).map((e) => {
          const eo = asObject(e);
          return {
            content: asString(eo?.content) ?? '',
            priority: asString(eo?.priority) ?? 'medium',
            status: asString(eo?.status) ?? 'pending',
          };
        });
        return { t: 'plan', id: planId, plan: { entries } };
      }
      case 'plan_removed': {
        const planId = asString(update.planId);
        return planId ? { t: 'planRemoved', id: planId } : null;
      }
      case 'available_commands_update':
        return { t: 'commands', commands: normalizeV1Commands(update.availableCommands) };
      // Modes and config options both feed one merged `config` event, so
      // these emit it themselves rather than returning a translation.
      case 'current_mode_update': {
        const s = this.state(sessionId);
        s.currentModeId = asString(update.currentModeId);
        this.emit(sessionId, { t: 'config', options: this.configOptionsFor(s) });
        return null;
      }
      case 'config_option_update': {
        const s = this.state(sessionId);
        s.configOptions = normalizeV1ConfigOptions(update.configOptions);
        this.emit(sessionId, { t: 'config', options: this.configOptionsFor(s) });
        return null;
      }
      case 'session_info_update': {
        const event: SessionEvent = { t: 'info' };
        if ('title' in update) event.title = asString(update.title);
        if ('updatedAt' in update) event.updatedAt = asString(update.updatedAt);
        return event;
      }
      case 'token_usage':
        // Ignore draft per-call counts; the context meter uses usage_update.
        return null;
      case 'usage_update': {
        const used = typeof update.used === 'number' ? update.used : 0;
        const size = typeof update.size === 'number' ? update.size : 0;
        const cost = asObject(update.cost);
        const event: SessionEvent = { t: 'usage', used, size, at: new Date().toISOString() };
        if ('cost' in update) {
          event.cost = cost
            ? {
                amount: typeof cost.amount === 'number' ? cost.amount : 0,
                currency: asString(cost.currency) ?? '',
              }
            : null;
        }
        return event;
      }
      case 'notice':
        return {
          t: 'notice',
          notice: {
            severity: asString(update.severity) ?? 'info',
            title: asString(update.title) ?? '',
            description: asString(update.description),
          },
        };
      case 'compaction_update': {
        const id = asString(update.compactionId);
        if (!id) return null;
        const patch: import('../model/types').CompactionPatch = {};
        if ('status' in update) patch.status = asString(update.status);
        if ('summary' in update) patch.summary = toContentBlocks(update.summary);
        if ('error' in update) patch.error = asString(update.error);
        return { t: 'compaction', id, patch };
      }
      case 'compaction_summary_chunk': {
        const id = asString(update.compactionId);
        const content = update.content as ContentBlock | undefined;
        if (!id || !content) return null;
        return { t: 'compactionSummary', id, content };
      }
      case 'subagent_update': {
        // A child announced by this (the parent) session.
        const patch = normalizeSubagentUpdate(update, 'announced');
        return patch ? { t: 'subagent', parentSessionId: sessionId, patch } : null;
      }
      case 'session_message':
      case 'session_message_chunk':
        return { t: 'sessionMessage', raw: update };
      default:
        return { t: 'unknown', raw: update };
    }
  }

  /**
   * v1 chunks carry no message id (unless the agent implements the message-id
   * RFD, in which case `provided` is used as is), so message boundaries are
   * inferred: a new message begins when the chunk role changes, after a tool
   * call, or when a user chunk opens a new turn. Ids are
   * `v1:t<turn>:user`, `v1:t<turn>:a<n>` (agent) and `v1:t<turn>:h<n>` (thought),
   * counted from the first chunk of the session's history. They depend only on
   * the sequence of updates, so the same history yields the same ids whether it
   * arrived live or by replay, which is what keeps view positions stable across
   * a re-replay.
   *
   * Opening a session starts its history over, so `resetMessageIds` clears the
   * counters whenever a load or resume goes out; a second open of the same
   * session on the same connection numbers it afresh.
   */
  private resetMessageIds(sessionId: string): void {
    const s = this.state(sessionId);
    s.turns = 0;
    s.agentCount = 0;
    s.thoughtCount = 0;
    s.lastRole = null;
    s.lastSyntheticId = null;
    s.afterTool = false;
  }

  private messageIdFor(sessionId: string, role: MessageRole, provided: string | null): string {
    const s = this.state(sessionId);
    if (provided) {
      s.lastRole = role;
      s.afterTool = false;
      return provided;
    }
    const canContinue = s.lastRole === role && !s.afterTool && s.lastSyntheticId !== null;
    if (canContinue && s.lastSyntheticId) {
      return s.lastSyntheticId;
    }
    let id: string;
    if (role === 'user') {
      s.turns += 1;
      s.agentCount = 0;
      s.thoughtCount = 0;
      id = `v1:t${s.turns}:user`;
    } else if (role === 'agent') {
      s.agentCount += 1;
      id = `v1:t${s.turns}:a${s.agentCount}`;
    } else {
      s.thoughtCount += 1;
      id = `v1:t${s.turns}:h${s.thoughtCount}`;
    }
    s.lastSyntheticId = id;
    s.lastRole = role;
    s.afterTool = false;
    return id;
  }

  /**
   * `tool_call` and `tool_call_update` both become one patch, containing only
   * the fields present: v1's `tool_call` creates the entity with defaults and
   * updates patch it, which is just what an upsert does. A `content` in an
   * update replaces the whole list, as in v2.
   */
  private toolEvent(sessionId: string, update: W): SessionEvent | null {
    const id = asString(update.toolCallId);
    if (!id) return null;
    const patch: import('../model/types').ToolCallPatch = {};
    if ('title' in update) patch.title = asString(update.title);
    if ('name' in update) patch.name = asString(update.name);
    if ('kind' in update) patch.kind = asString(update.kind) ?? 'other';
    if ('status' in update) patch.status = asString(update.status) ?? 'pending';
    if ('content' in update) patch.content = normalizeV1ToolContent(update.content);
    if ('locations' in update) {
      patch.locations = asArray(update.locations)
        .map((l) => {
          const lo = asObject(l);
          if (!lo || typeof lo.path !== 'string') return null;
          return { path: lo.path, line: typeof lo.line === 'number' ? lo.line : null };
        })
        .filter((l): l is { path: string; line: number | null } => l !== null);
    }
    if ('rawInput' in update) patch.rawInput = update.rawInput ?? null;
    if ('rawOutput' in update) patch.rawOutput = update.rawOutput ?? null;
    // Tool activity ends the open synthesised message, so text after it is a new message.
    const s = this.state(sessionId);
    s.afterTool = true;
    s.lastSyntheticId = null;
    return { t: 'tool', id, patch };
  }

  /**
   * v1 has `modes` with their own `session/set_mode` next to config options.
   * The model has only config options, so the modes appear as a synthesised
   * select option, `configId: 'mode'`, category `mode`, flagged `viaMode` so
   * that setting it is routed to `session/set_mode`. If the agent already offers
   * a `mode`-category config option, that one wins and `modes` is ignored.
   */
  private configOptionsFor(s: V1SessionState): ConfigOption[] {
    const options = s.configOptions ? [...s.configOptions] : [];
    const hasExplicitMode = options.some((o) => o.category === 'mode' && !o.viaMode);
    if (!hasExplicitMode && s.modes && s.modes.length > 0) {
      options.unshift({
        configId: 'mode',
        name: 'Mode',
        category: 'mode',
        type: 'select',
        currentValue: s.currentModeId,
        options: s.modes.map((m) => ({
          value: m.id,
          name: m.name,
          description: m.description ?? null,
        })),
        viaMode: true,
      });
    }
    return options;
  }

  private applyModesState(sessionId: string, modes: ModesState | null): void {
    if (!modes) return;
    const s = this.state(sessionId);
    s.modes = modes.availableModes ?? [];
    s.currentModeId = modes.currentModeId ?? null;
    this.emit(sessionId, { t: 'config', options: this.configOptionsFor(s) });
  }

  // -- agent → client requests ---------------------------------------------

  private handlePermission(params: unknown, id: JsonRpcId): Promise<unknown> {
    return new Promise((resolve) => {
      const p = asObject(params);
      // The v1 request carries its tool call inline rather than referring to
      // one already announced; emit it as a tool event so the permission card
      // has a tool call to sit at.
      const toolCall = asObject(p?.toolCall);
      const sessionId = asString(p?.sessionId) ?? '';
      if (toolCall && typeof toolCall.toolCallId === 'string' && sessionId) {
        const event = this.toolEvent(sessionId, toolCall);
        if (event) this.emit(sessionId, event);
      }
      const request = makePermissionRequest(
        {
          sessionId: p?.sessionId,
          title: toolCall?.title ?? asString(p?.title) ?? 'Permission request',
          description: p?.description,
          options: p?.options,
          toolCall: p?.toolCall,
        },
        (outcome: import('../model/types').PermissionOutcome) =>
          resolve(
            outcome.outcome === 'cancelled'
              ? { outcome: { outcome: 'cancelled' } }
              : { outcome: { outcome: 'selected', optionId: outcome.optionId } },
          ),
      );
      if (!request) {
        resolve({ outcome: { outcome: 'cancelled' } });
        return;
      }
      request.requestId = id as string | number;
      // Synthesised activity: `requires_action` while the permission is
      // pending, back to `running` once answered. Only for a turn this
      // adapter started; see the file header.
      if (this.turnInFlight.has(sessionId))
        this.emit(sessionId, { t: 'activity', state: 'requires_action' });
      const respond = request.respond;
      request.respond = (outcome: import('../model/types').PermissionOutcome) => {
        respond(outcome);
        if (this.turnInFlight.has(sessionId))
          this.emit(sessionId, { t: 'activity', state: 'running' });
      };
      this.deliver(request);
    });
  }

  private handleElicitation(params: unknown, id: JsonRpcId): Promise<unknown> {
    return new Promise((resolve) => {
      const request = makeElicitationRequest(params, (action) => resolve(action));
      if (!request) {
        resolve({ action: 'cancel' });
        return;
      }
      request.requestId = id as string | number;
      this.deliver(request);
    });
  }

  // -- session api ----------------------------------------------------------

  private makeSessionApi(): SessionApi {
    const peer = this.peer;
    const short = <T>(method: string, params?: unknown) =>
      peer.request<T>(method, params, { timeoutMs: SHORT_TIMEOUT_MS });
    const modesFrom = (res: W | null): ModesState | null => {
      const modes = asObject(res?.modes);
      if (!modes) return null;
      return {
        currentModeId: asString(modes.currentModeId),
        availableModes: asArray(modes.availableModes).map((m) => {
          const mo = asObject(m);
          return {
            id: asString(mo?.id) ?? '',
            name: asString(mo?.name) ?? '',
            description: asString(mo?.description),
          };
        }),
      };
    };
    return {
      list: async (opts) => {
        const res = asObject(
          await short('session/list', { cwd: opts?.cwd ?? null, cursor: opts?.cursor ?? null }),
        );
        return {
          sessions: toSessions(res?.sessions),
          nextCursor: asString(res?.nextCursor) ?? undefined,
        };
      },
      create: async (opts) => {
        const res = asObject(await short('session/new', { cwd: opts.cwd, mcpServers: [] }));
        const sessionId = asString(res?.sessionId) ?? '';
        this.applyModesState(sessionId, modesFrom(res));
        const s = this.state(sessionId);
        s.configOptions = normalizeV1ConfigOptions(res?.configOptions);
        // v1 has no commands in the response; they follow as an
        // `available_commands_update`.
        return {
          sessionId,
          configOptions: this.configOptionsFor(s),
          commands: [],
        };
      },
      openWithReplay: async (sessionId, cwd) => {
        // `session/load` replays history as notifications, then responds; the
        // response is the only signal that replay is over, so it becomes `replayComplete`.
        this.resetMessageIds(sessionId);
        const res = asObject(
          await peer.request('session/load', { sessionId, cwd, mcpServers: [] }, { timeoutMs: 0 }),
        );
        this.applyModesState(sessionId, modesFrom(res));
        const s = this.state(sessionId);
        s.configOptions = normalizeV1ConfigOptions(res?.configOptions);
        this.emit(sessionId, { t: 'config', options: this.configOptionsFor(s) });
        this.emit(sessionId, { t: 'replayComplete' });
        return { configOptions: this.configOptionsFor(s), commands: [] };
      },
      resumeWithoutReplay: async (sessionId, cwd) => {
        // No history to wait for: the boundary is immediate.
        this.resetMessageIds(sessionId);
        const res = asObject(await short('session/resume', { sessionId, cwd, mcpServers: [] }));
        this.applyModesState(sessionId, modesFrom(res));
        const s = this.state(sessionId);
        s.configOptions = normalizeV1ConfigOptions(res?.configOptions);
        this.emit(sessionId, { t: 'config', options: this.configOptionsFor(s) });
        this.emit(sessionId, { t: 'replayComplete' });
        return { configOptions: this.configOptionsFor(s), commands: [] };
      },
      prompt: async (sessionId, content) => {
        // The response marks the end of the turn, so `activity` is `running`
        // from here until it settles. A turn that ends reports `idle` with
        // its stop reason. A request that dies with the socket reports
        // `unknown` — the turn may still be running on the agent, and v1
        // has no way to ask — while an agent-side error never started a
        // turn, so there it is `idle`.
        //
        // Every `idle` this synthesises also reports `background: []`: a
        // v1 turn is request-scoped, so when it ends nothing of it can
        // still be running, and the model can stop believing any call it
        // holds as unfinished (`docs/decisions/unreported-ends.md`). The
        // `unknown` after a fatal loss reports no list: the turn may
        // outlive the socket, so nothing is marked either way.
        this.turnInFlight.add(sessionId);
        this.emit(sessionId, { t: 'activity', state: 'running' });
        try {
          const res = asObject(
            await peer.request('session/prompt', { sessionId, prompt: content }, { timeoutMs: 0 }),
          );
          this.turnInFlight.delete(sessionId);
          const stopReason = asString(res?.stopReason) ?? 'end_turn';
          this.emit(sessionId, { t: 'activity', state: 'idle', stopReason, background: [] });
          return { stopReason };
        } catch (err) {
          this.turnInFlight.delete(sessionId);
          const fatal = err instanceof RpcError && err.fatal;
          this.emit(sessionId, {
            t: 'activity',
            state: fatal ? 'unknown' : 'idle',
            ...(fatal ? {} : { background: [] }),
          });
          throw err;
        }
      },
      cancel: (sessionId) => peer.notify('session/cancel', { sessionId }),
      // v1 knows no cursors (the client does not opt in), so `cursorId` is
      // only what a caller might hold from elsewhere; the v1 adapter never
      // produces one.
      fork: async (opts) => {
        const res = asObject(
          await short('session/fork', {
            sessionId: opts.sessionId,
            cursorId: opts.cursorId ?? null,
            cwd: opts.cwd,
            mcpServers: [],
          }),
        );
        const sessionId = asString(res?.sessionId) ?? '';
        this.applyModesState(sessionId, modesFrom(res));
        const s = this.state(sessionId);
        s.configOptions = normalizeV1ConfigOptions(res?.configOptions);
        return { sessionId, configOptions: this.configOptionsFor(s), commands: [] };
      },
      setConfigOption: async (sessionId, configId, value) => {
        const s = this.state(sessionId);
        const option = this.configOptionsFor(s).find((o) => o.configId === configId);
        if (option?.viaMode) {
          // A synthesised mode option: see `configOptionsFor`.
          await short('session/set_mode', { sessionId, modeId: value });
          s.currentModeId = String(value);
        } else {
          // Select options go without a `type`; boolean ones name it.
          const params: Record<string, unknown> =
            typeof value === 'boolean'
              ? { sessionId, configId, type: 'boolean', value }
              : { sessionId, configId, value };
          const res = asObject(await short('session/set_config_option', params));
          s.configOptions = normalizeV1ConfigOptions(res?.configOptions) ?? s.configOptions;
        }
        this.emit(sessionId, { t: 'config', options: this.configOptionsFor(s) });
        return { configOptions: this.configOptionsFor(s) };
      },
      setTitle: async (sessionId, title) => {
        const res = asObject(await short('session/set_title', { sessionId, title }));
        return { title: asString(res?.title) ?? title };
      },
      close: async (sessionId) => {
        await short('session/close', { sessionId }).catch(() => undefined);
      },
      remove: async (sessionId) => {
        await short('session/delete', { sessionId });
      },
    };
  }
}

/**
 * v1 tool call content. A diff carries one file's before/after text, which
 * becomes a single-file diff block; a missing `oldText` means the file is
 * new. v1 cannot express delete or move there. Other content passes through.
 */
function normalizeV1ToolContent(raw: unknown): ToolCallContent[] {
  return toToolCallContent(raw).map((item) => {
    const o = item as Record<string, unknown>;
    if (o?.type === 'diff' && typeof o.path === 'string') {
      const oldText = typeof o.oldText === 'string' ? o.oldText : undefined;
      return {
        type: 'diff',
        changes: [
          {
            path: o.path,
            operation: oldText === undefined ? 'add' : 'modify',
            oldText,
            newText: typeof o.newText === 'string' ? o.newText : '',
          },
        ],
        raw: o,
      } as ToolCallContent;
    }
    return item;
  });
}
