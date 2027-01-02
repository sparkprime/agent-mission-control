/**
 * The ACP v2 adapter. The model is v2-shaped, so this is nearly the identity
 * function: `session/update` is already an upsert stream with message ids, an
 * explicit `replay_complete`, and `state_update` for the session's activity.
 * What it does is apply v2's patch semantics exactly (an omitted field is
 * unchanged, `null` clears, a value replaces, chunks append, plans replace
 * whole), read each payload defensively, and decode terminal bytes.
 *
 * v2 is a draft whose wire format may still change. This file and the
 * handshake in `negotiate.ts` are the only code that knows its wire details, so
 * a change to the draft lands here.
 */
import type {
  AgentCapabilities,
  AuthMethod,
  AvailableCommand,
  ConfigOption,
  ContentBlock,
  SessionEvent,
} from '../model/types';
import type { RpcPeer } from '../transport/rpc-peer';
import type { JsonRpcId } from '../transport/wire';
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

function normalizeV2ConfigOptions(raw: unknown): ConfigOption[] {
  return asArray(raw)
    .map((entry) => {
      const o = asObject(entry);
      if (!o || typeof o.configId !== 'string') return null;
      const type = typeof o.type === 'string' ? o.type : 'select';
      const option: ConfigOption = {
        configId: o.configId,
        name: asString(o.name) ?? o.configId,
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
            if (!go || typeof go.groupId !== 'string') return null;
            return {
              groupId: go.groupId,
              name: asString(go.name) ?? go.groupId,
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
        option.options =
          groups.length > 0 && asObject(o.options[0])?.groupId !== undefined ? groups : options;
      }
      return option;
    })
    .filter((o): o is ConfigOption => o !== null);
}

function normalizeV2Commands(raw: unknown): AvailableCommand[] {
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
 * Reads the `initialize` response. In v2, `capabilities.session` being present
 * at all means the baseline session methods (`session/new`, `list`, `resume`
 * with replay, `close`, `prompt`, `cancel`), so those flags follow from it; an
 * agent without it supports no sessions, reads as `list: false`, and is
 * rejected by `negotiate`. `delete` and `title` are separate opt-ins. Queued
 * prompts and tool/terminal cancel are part of v2 itself.
 */
function normalizeV2Capabilities(response: W): AgentCapabilities {
  const caps = asObject(response.capabilities);
  const session = asObject(caps?.session);
  const prompt = asObject(session?.prompt);
  const mcp = asObject(session?.mcp);
  return {
    protocolVersion: 2,
    agent: {
      name: asString(asObject(response.info)?.name) ?? 'unknown agent',
      title: asString(asObject(response.info)?.title) ?? undefined,
      version: asString(asObject(response.info)?.version) ?? undefined,
    },
    authMethods: normalizeAuthMethods(response.authMethods),
    session: {
      list: session != null,
      resumeWithReplay: true,
      resume: true,
      close: true,
      delete: session?.delete != null,
      fork: session?.fork != null,
      title: session?.title != null,
      additionalDirectories: session?.additionalDirectories != null,
    },
    prompt: {
      image: prompt?.image != null,
      audio: prompt?.audio != null,
      embeddedContext: prompt?.embeddedContext != null,
    },
    mcp: { http: mcp?.http != null, sse: false },
    queuedPrompts: true,
    toolCancel: true,
  };
}

export class V2Adapter extends BaseAdapter {
  readonly version = 2 as const;
  readonly capabilities: AgentCapabilities;
  readonly agentInfo: { name: string; title?: string; version?: string };
  readonly authMethods: AuthMethod[];
  readonly sessionApi: SessionApi;

  private readonly peer: RpcPeer;
  private readonly decoders = new Map<string, TextDecoder>();

  constructor(peer: RpcPeer, initializeResponse: W) {
    super();
    this.peer = peer;
    this.capabilities = normalizeV2Capabilities(initializeResponse);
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

  // -- wire → events ------------------------------------------------------

  private onSessionUpdate(params: unknown): void {
    const p = asObject(params);
    const sessionId = asString(p?.sessionId);
    const update = asObject(p?.update);
    if (!sessionId || !update) return;
    const event = this.translateUpdate(update, sessionId);
    if (event) this.emit(sessionId, event);
  }

  /**
   * The vendor child-session envelope (see `subagents.ts`), handled as in the
   * v1 adapter. The v2 handshake does not opt into it, so it arrives only from
   * an agent that sends it unasked.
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
      const event = this.translateUpdate(parsed.update);
      if (event) this.emit(parsed.childSessionId, event);
    });
  }

  private translateUpdate(update: W, sessionId = ''): SessionEvent | null {
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        return chunkEvent('user', update);
      case 'agent_message_chunk':
        return chunkEvent('agent', update);
      case 'agent_thought_chunk':
        return chunkEvent('thought', update);
      case 'user_message':
      case 'agent_message':
      case 'agent_thought': {
        const role =
          update.sessionUpdate === 'user_message'
            ? 'user'
            : update.sessionUpdate === 'agent_message'
              ? 'agent'
              : 'thought';
        const id = asString(update.messageId);
        if (!id) return null;
        const event: SessionEvent = { t: 'message', role, id };
        if ('content' in update) event.content = toContentBlocks(update.content);
        return event;
      }
      // A missing `state` is reported as `unknown`.
      case 'state_update': {
        const state = (asString(update.state) ??
          'unknown') as import('../model/types').ActivityState;
        const stopReason = asString(update.stopReason) ?? undefined;
        const background = asArray(update.background)
          .map((b): import('../model/types').BackgroundItem | null => {
            const o = asObject(b);
            if (!o) return null;
            const type = asString(o.type) ?? 'other';
            const id =
              asString(o.terminalId) ?? asString(o.toolCallId) ?? asString(o.sessionId) ?? '';
            return { type, id, raw: o };
          })
          .filter((b): b is import('../model/types').BackgroundItem => b !== null);
        return { t: 'activity', state, stopReason, background };
      }
      case 'tool_call_content_chunk': {
        const id = asString(update.toolCallId);
        if (!id) return null;
        return { t: 'toolContentChunk', id, content: normalizeToolContent(update.content) };
      }
      case 'tool_call_update':
        return this.toolEvent(update);
      case 'terminal_update':
        return this.terminalEvent(update);
      // Chunks are base64 bytes; see `decode`.
      case 'terminal_output_chunk': {
        const id = asString(update.terminalId);
        const data = asString(update.data);
        if (!id || data === null) return null;
        return { t: 'terminalOutput', id, text: this.decode(id, data) };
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
        return { t: 'commands', commands: normalizeV2Commands(update.availableCommands) };
      case 'config_option_update':
        return { t: 'config', options: normalizeV2ConfigOptions(update.configOptions) };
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
      case 'replay_complete':
        return { t: 'replayComplete' };
      case 'subagent_update': {
        // A child announced by this (the parent) session.
        const patch = normalizeSubagentUpdate(update, 'announced');
        return patch ? { t: 'subagent', parentSessionId: sessionId, patch } : null;
      }
      case 'session_message':
      case 'session_message_chunk':
        return { t: 'sessionMessage', raw: update };
      // A cursor: one position a method can act at (the session-cursors RFD).
      // Upsert keyed by cursorId; the reducer applies the patch semantics.
      case 'cursor_update': {
        const cursorId = asString(update.cursorId);
        if (!cursorId) return null;
        const patch: import('../model/types').CursorPatch = {};
        if ('capabilities' in update) {
          const caps = asObject(update.capabilities);
          patch.capabilities = caps ? { fork: caps.fork != null } : null;
        }
        const anchor = asObject(update.anchor);
        const type = asString(anchor?.type);
        if (anchor && type) {
          patch.anchor = {
            type,
            // A missing position stays unreadable rather than defaulting:
            // guessing a side the agent did not name would place the cursor
            // somewhere no method accepts.
            position: asString(anchor.position) ?? '',
            id:
              asString(anchor.messageId) ??
              asString(anchor.toolCallId) ??
              asString(anchor.compactionId) ??
              '',
          };
        }
        return { t: 'cursor', id: cursorId, patch };
      }
      default:
        // Preserved and shown generically.
        return { t: 'unknown', raw: update };
    }
  }

  private toolEvent(update: W): SessionEvent | null {
    const id = asString(update.toolCallId);
    if (!id) return null;
    const patch: import('../model/types').ToolCallPatch = {};
    if ('title' in update) patch.title = asString(update.title);
    if ('name' in update) patch.name = asString(update.name);
    if ('kind' in update) patch.kind = asString(update.kind) ?? 'other';
    if ('status' in update) patch.status = asString(update.status) ?? 'pending';
    if ('content' in update)
      patch.content = toToolCallContent(update.content).map(normalizeToolContent);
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
    if ('capabilities' in update) {
      patch.cancellable =
        asObject(update.capabilities)?.cancel != null
          ? true
          : update.capabilities === null
            ? false
            : null;
      if (patch.cancellable === null) patch.cancellable = undefined;
    }
    return { t: 'tool', id, patch };
  }

  private terminalEvent(update: W): SessionEvent | null {
    const id = asString(update.terminalId);
    if (!id) return null;
    const patch: import('../model/types').TerminalPatch = {};
    if ('command' in update) patch.command = asString(update.command);
    if ('cwd' in update) patch.cwd = asString(update.cwd);
    if ('output' in update) {
      const output = asObject(update.output);
      const data = asString(output?.data);
      // Replacement snapshot: reset the streaming decoder.
      this.decoders.delete(id);
      patch.output = data !== null ? this.decode(id, data) : '';
    }
    const exit = asObject(update.exitStatus);
    if ('exitStatus' in update) {
      patch.exited = update.exitStatus != null;
      patch.exitCode = exit && typeof exit.exitCode === 'number' ? exit.exitCode : null;
      patch.exitSignal = asString(exit?.signal);
    }
    const size = asObject(update.size);
    if ('size' in update) {
      patch.cols = size && typeof size.columns === 'number' ? size.columns : null;
      patch.rows = size && typeof size.rows === 'number' ? size.rows : null;
    }
    if ('capabilities' in update) {
      const canCancel = asObject(update.capabilities)?.cancel != null;
      patch.cancellable = update.capabilities != null ? canCancel : false;
    }
    return { t: 'terminal', id, patch };
  }

  /**
   * One streaming `TextDecoder` per terminal, so a multi-byte character split
   * across two chunks decodes correctly. A `terminal_update` carrying `output`
   * is a replacement snapshot and restarts the decoder.
   */
  private decode(terminalId: string, base64: string): string {
    const bytes = base64ToBytes(base64);
    let decoder = this.decoders.get(terminalId);
    if (!decoder) {
      decoder = new TextDecoder('utf-8', { fatal: false });
      this.decoders.set(terminalId, decoder);
    }
    return decoder.decode(bytes, { stream: true });
  }

  // -- agent → client requests ---------------------------------------------

  private handlePermission(params: unknown, id: JsonRpcId): Promise<unknown> {
    return new Promise((resolve) => {
      const request = makePermissionRequest(
        params,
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
        const res = asObject(
          await short('session/new', {
            cwd: opts.cwd,
            additionalDirectories: opts.additionalDirectories ?? [],
          }),
        );
        return {
          sessionId: asString(res?.sessionId) ?? '',
          configOptions: normalizeV2ConfigOptions(res?.configOptions),
          commands: normalizeV2Commands(res?.availableCommands),
        };
      },
      openWithReplay: async (sessionId, cwd) => {
        // The agent ends the replay with a `replay_complete` update.
        const res = asObject(
          await peer.request(
            'session/resume',
            { sessionId, cwd, replayFrom: { type: 'start' } },
            { timeoutMs: 0 },
          ),
        );
        return {
          configOptions: normalizeV2ConfigOptions(res?.configOptions),
          commands: normalizeV2Commands(res?.availableCommands),
        };
      },
      resumeWithoutReplay: async (sessionId, cwd) => {
        const res = asObject(
          await peer.request('session/resume', { sessionId, cwd }, { timeoutMs: SHORT_TIMEOUT_MS }),
        );
        return {
          configOptions: normalizeV2ConfigOptions(res?.configOptions),
          commands: normalizeV2Commands(res?.availableCommands),
        };
      },
      prompt: async (sessionId, content) => {
        // The response only acknowledges insertion; the turn is tracked by
        // `state_update`. The key lets the agent de-duplicate a repeated submission.
        const res = asObject(
          await peer.request(
            'session/prompt',
            { sessionId, prompt: content, idempotencyKey: randomKey() },
            { timeoutMs: 0 },
          ),
        );
        return { messageId: asString(res?.messageId) ?? undefined };
      },
      cancel: (sessionId) => peer.notify('session/cancel', { sessionId }),
      fork: async (opts) => {
        const res = asObject(
          await short('session/fork', {
            sessionId: opts.sessionId,
            cursorId: opts.cursorId ?? null,
            cwd: opts.cwd,
          }),
        );
        return {
          sessionId: asString(res?.sessionId) ?? '',
          configOptions: normalizeV2ConfigOptions(res?.configOptions),
          commands: normalizeV2Commands(res?.availableCommands),
        };
      },
      setConfigOption: async (sessionId, configId, value) => {
        const type = typeof value === 'boolean' ? 'boolean' : 'id';
        const res = asObject(
          await short('session/set_config_option', { sessionId, configId, type, value }),
        );
        return { configOptions: normalizeV2ConfigOptions(res?.configOptions) };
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
      cancelToolCall: async (sessionId, toolCallId) => {
        await short('tool_call/cancel', { sessionId, toolCallId });
      },
      cancelTerminal: async (sessionId, terminalId) => {
        await short('terminal/cancel', { sessionId, terminalId });
      },
    };
  }
}

function chunkEvent(role: 'user' | 'agent' | 'thought', update: W): SessionEvent | null {
  const id = asString(update.messageId);
  if (!id) return null;
  const content = update.content as ContentBlock | undefined;
  if (!content || typeof content !== 'object') return null;
  return { t: 'message', role, id, append: [content] };
}

/**
 * v2 tool call content. A diff is structured file operations plus an optional
 * git patch; the patch text is kept for the renderer to parse (see
 * `FileChange` in the model). Other content passes through.
 */
function normalizeToolContent(raw: unknown): import('../model/types').ToolCallContent {
  const o = asObject(raw);
  if (!o) return { type: 'unknown' };
  if (o.type === 'content') {
    return { type: 'content', content: o.content };
  }
  if (o.type === 'diff') {
    // v2 diff: structured `changes` + optional `patch`.
    const changes = asArray(o.changes).map((c) => {
      const co = asObject(c);
      const operation = asString(co?.operation) ?? 'other';
      const path = asString(co?.path) ?? '';
      return {
        path,
        oldPath: asString(co?.oldPath) ?? undefined,
        operation,
        meta: co ?? {},
      };
    });
    const patch = asObject(o.patch);
    return {
      type: 'diff',
      changes,
      patchText: asString(patch?.text) ?? undefined,
      patchFormat: asString(patch?.format) ?? 'git_patch',
    };
  }
  return o as unknown as import('../model/types').ToolCallContent;
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomKey(): string {
  return `amc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
