import type { FakeAgentOptions, MockSession } from './agent';
import { FakeAgentWithSubagents } from './delegation';
import type { PeerAttachment } from './peers';
import { RpcError } from '../../../src/app/core/acp/transport/wire';

/**
 * The ACP v1 agent: the wire shapes listed for v1 in the brain README. With
 * `minimal` it is the `v1-minimal` profile, an agent that advertises only
 * `session/list` and no prompt capabilities, and answers `session/load` and
 * `session/resume` with "method not found".
 */
export class FakeAgentV1 extends FakeAgentWithSubagents {
  constructor(
    url: string,
    private readonly minimal: boolean,
    options: FakeAgentOptions = {},
  ) {
    super(url, options);
  }

  /** v1 agents expose modes through `modes` and `session/set_mode`, not as a config option. */
  protected override configOptions(session?: MockSession | null): Record<string, unknown>[] {
    return super.configOptions(session).filter((option) => option['configId'] !== 'mode');
  }

  protected async initialize(params: unknown): Promise<unknown> {
    const requested = (params as { protocolVersion?: number })?.protocolVersion ?? 1;
    const caps: Record<string, unknown> = {
      promptCapabilities: this.minimal
        ? {}
        : {
            image: this.hasImage(),
            audio: this.hasAudio(),
            embeddedContext: true,
          },
      mcpCapabilities: { http: true, sse: true },
    };
    if (!this.minimal) {
      caps.loadSession = true;
      caps.sessionCapabilities = {
        list: {},
        delete: {},
        close: {},
        resume: {},
        additionalDirectories: {},
      };
      if (this.canFork()) (caps.sessionCapabilities as Record<string, unknown>).fork = {};
      if (this.canSetTitle()) (caps.sessionCapabilities as Record<string, unknown>).title = {};
    } else {
      caps.sessionCapabilities = { list: {} };
    }
    return {
      protocolVersion: Math.min(1, requested),
      agentInfo: { name: 'mock-agent-v1', version: '1.8.2' },
      agentCapabilities: caps,
    };
  }

  protected async listSessions(params: unknown): Promise<unknown> {
    const cwd = (params as { cwd?: string })?.cwd ?? null;
    const cursor = (params as { cursor?: string })?.cursor ?? null;
    // A spec-conformant agent does not list announced children (the client
    // learns of them from `subagent_update`); an envelope child is a normal
    // session to its agent and stays listed.
    let list = [...this.sessions.values()]
      .filter((s) => !(s.childParent && !s.childParent.envelope))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (cwd) list = list.filter((s) => s.cwd === cwd);
    const pageSize = 5;
    const start = cursor ? Number(cursor) : 0;
    const page = list.slice(start, start + pageSize);
    const next = start + pageSize < list.length ? String(start + pageSize) : null;
    return {
      sessions: page.map((s) => ({
        sessionId: s.sessionId,
        cwd: s.cwd,
        title: s.title,
        updatedAt: s.updatedAt,
      })),
      nextCursor: next,
    };
  }

  protected async newSession(params: unknown, attachment: PeerAttachment): Promise<unknown> {
    const { sessionId, session } = await this.commonNewSession(params, attachment);
    return { sessionId, modes: this.modes(session), configOptions: this.configOptions(session) };
  }

  /** v1 knows no cursors (the client never opts in), so a fork carries none. */
  protected override forkResult(session: MockSession): unknown {
    return {
      sessionId: session.sessionId,
      modes: this.modes(session),
      configOptions: this.configOptions(session),
    };
  }

  protected async loadSession(params: unknown, attachment: PeerAttachment): Promise<unknown> {
    if (this.minimal) throw new RpcError(-32601, 'Method not found: session/load');
    const session = this.getSession(params);
    if (!session) throw new RpcError(-32002, 'Session not found');
    if (session.childParent && !session.childParent.envelope) {
      // An announced child is not loadable.
      throw new RpcError(-32602, 'Not permitted for a subagent session');
    }
    attachment.opened.add(session.sessionId);
    this.emitStoredTitle(session, attachment);
    for (const notification of session.history) {
      attachment.peer.notify(notification.method, notification.params);
    }
    // The parent's replay carries its announced children's history too, and
    // the response is the boundary: current announcements follow it.
    this.replayChildHistory(session.sessionId, attachment);
    setTimeout(() => this.emitCurrentSubagents(session, attachment), 0);
    return { modes: this.modes(session), configOptions: this.configOptions(session) };
  }

  protected async resumeSession(params: unknown, attachment: PeerAttachment): Promise<unknown> {
    if (this.minimal) throw new RpcError(-32601, 'Method not found: session/resume');
    const session = this.getSession(params);
    if (!session) throw new RpcError(-32002, 'Session not found');
    if (session.childParent && !session.childParent.envelope) {
      throw new RpcError(-32602, 'Not permitted for a subagent session');
    }
    attachment.opened.add(session.sessionId);
    this.emitStoredTitle(session, attachment);
    // No replay: everything from the response on is current.
    setTimeout(() => this.emitCurrentSubagents(session, attachment), 0);
    return { modes: this.modes(session), configOptions: this.configOptions(session) };
  }

  protected async prompt(params: unknown, attachment: PeerAttachment): Promise<unknown> {
    await this.promptCommon(params, attachment);
    return { stopReason: 'end_turn' };
  }

  protected async setMode(params: unknown): Promise<unknown> {
    const session = this.getSession(params);
    if (session?.childParent && !session.childParent.envelope) {
      throw new RpcError(-32602, 'Not permitted for a subagent session');
    }
    const modeId = (params as { modeId?: string })?.modeId;
    if (session && modeId) session.config['mode'] = modeId;
    this.update(session?.sessionId ?? '', {
      sessionUpdate: 'current_mode_update',
      currentModeId: modeId,
    });
    return {};
  }

  protected async setConfigOption(params: unknown): Promise<unknown> {
    const session = this.getSession(params);
    const configId = (params as { configId?: string })?.configId;
    const value = (params as { value?: unknown })?.value;
    if (session && configId) session.config[configId] = value;
    return { configOptions: this.configOptions(session) };
  }

  protected async deleteSession(params: unknown): Promise<unknown> {
    const session = this.getSession(params);
    if (session?.childParent && !session.childParent.envelope) {
      // An announced child cannot be deleted by the client.
      throw new RpcError(-32602, 'Not permitted for a subagent session');
    }
    if (session) this.sessions.delete(session.sessionId);
    return {};
  }

  protected update(sessionId: string, update: Record<string, unknown>): void {
    if (!sessionId) return;
    this.recordNotification(sessionId, { method: 'session/update', params: { sessionId, update } });
  }

  /** v1-shaped read tool call for a child's short turn. */
  protected updateToolCall(push: (u: Record<string, unknown>) => void): void {
    push({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_scout',
      title: 'Read src/auth/login.test.ts',
      kind: 'read',
      status: 'in_progress',
      locations: [{ path: '/home/user/agent-mission-control/src/auth/login.test.ts' }],
    });
    push({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_scout',
      status: 'completed',
      content: [
        {
          type: 'content',
          content: {
            type: 'text',
            text: '12: it("rejects an empty token", () => { ... })',
          },
        },
      ],
    });
  }

  // v1 emits chunks without message ids.

  protected emitUserMessage(
    push: (u: Record<string, unknown>) => void,
    text: string,
    opts: { live: boolean },
  ): void {
    void opts;
    push({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
  }

  protected emitThought(
    push: (u: Record<string, unknown>) => void,
    text: string,
    opts: { live: boolean },
  ): void {
    void opts;
    push({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } });
  }

  protected emitPlan(push: (u: Record<string, unknown>) => void, opts: { live: boolean }): void {
    void opts;
    push({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read the failing test', priority: 'high', status: 'completed' },
        { content: 'Locate the regression in `src/auth`', priority: 'high', status: 'in_progress' },
        { content: 'Fix and re-run the suite', priority: 'medium', status: 'pending' },
      ],
    });
  }

  protected emitToolCalls(
    push: (u: Record<string, unknown>) => void,
    opts: { live: boolean },
  ): void {
    void opts;
    push({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_read',
      title: 'Read src/auth/login.ts',
      kind: 'read',
      status: 'in_progress',
      locations: [{ path: '/home/user/agent-mission-control/src/auth/login.ts' }],
    });
    push({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_read',
      status: 'completed',
      content: [
        {
          type: 'content',
          content: {
            type: 'text',
            text: '42: export function login(user: string, token: string) {\n43:   if (!token) return null;\n44:   return session(user, token);\n45: }',
          },
        },
      ],
    });
    push({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_edit',
      title: 'Edit src/auth/login.ts',
      kind: 'edit',
      status: 'in_progress',
      locations: [{ path: '/home/user/agent-mission-control/src/auth/login.ts', line: 43 }],
    });
    push({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_edit',
      status: 'completed',
      content: [
        {
          type: 'diff',
          path: '/home/user/agent-mission-control/src/auth/login.ts',
          oldText:
            'export function login(user: string, token: string) {\n  if (!token) return null;\n  return session(user, token);\n}',
          newText:
            'export function login(user: string, token: string) {\n  if (!user || !token) return null;\n  audit("login", user);\n  return session(user, token);\n}',
        },
      ],
    });
    push({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_run',
      title: 'Run npm test',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'npm test' },
    });
    push({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_run',
      status: 'completed',
      content: [
        {
          type: 'content',
          content: {
            type: 'text',
            text: '$ npm test\n✓ src/auth/login.test.ts (8 tests)\n✓ src/core/reducers (24 tests)\n\nTests  32 passed (32)',
          },
        },
      ],
    });
  }

  protected override emitTerminalOutput(push: (u: Record<string, unknown>) => void): void {
    void push;
  }

  protected emitAgentMessage(
    push: (u: Record<string, unknown>) => void,
    opts: { live: boolean },
  ): void {
    const text =
      'The auth test is fixed: `login()` now validates both `user` and `token`, and writes an audit entry. All 32 tests pass.';
    if (opts.live) {
      // Live chunk boundaries fall mid code span and mid word, like a token
      // stream; joined, they are one document (ACP's rule for adjacent text
      // content). Replay history keeps one whole chunk per message, the way
      // a v1 agent rebuilds a turn for replay.
      for (const chunk of [
        'The auth test is fixed: `login',
        '()` now validates both `user` and `token`, and writes an audit entry. All 32 tes',
        'ts pass.',
      ]) {
        push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } });
      }
      return;
    }
    push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  }

  protected emitState(
    push: (u: Record<string, unknown>) => void,
    state: string,
    stopReason?: string,
  ): void {
    void push;
    void state;
    void stopReason;
    // v1 has no state notifications: the client synthesises activity from
    // the prompt request lifecycle.
  }

  protected override emitToolCallStart(push: (u: Record<string, unknown>) => void): void {
    push({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_ghost',
      title: 'Run npm run watch',
      name: 'run',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'npm run watch' },
    });
  }

  protected override promptResult(messageId: string | undefined, stopReason: string): unknown {
    void messageId;
    return { stopReason };
  }
}
