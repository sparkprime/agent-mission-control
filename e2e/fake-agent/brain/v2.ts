import { toBase64 } from './agent';
import { FakeAgentWithSubagents } from './delegation';
import type { PeerAttachment } from './peers';
import { RpcError } from '../../../src/app/core/acp/transport/wire';

/**
 * The ACP v2 agent: the wire shapes listed for v2 in the brain README. The
 * same class serves the `no-list` profile, told apart by the URL the server
 * gives it.
 */
export class FakeAgentV2 extends FakeAgentWithSubagents {
  private terminalSeq = 0;

  protected async initialize(params: unknown): Promise<unknown> {
    void params;
    if (this.url.includes('no-list')) {
      return {
        protocolVersion: 2,
        info: { name: 'no-list-agent', title: 'No-List Agent', version: '1.0.0' },
        // No `capabilities.session` at all: this agent cannot list sessions,
        // so the client rejects it at connect time.
        capabilities: {},
      };
    }
    const promptCaps: Record<string, unknown> = { embeddedContext: {} };
    if (this.hasImage()) promptCaps.image = {};
    if (this.hasAudio()) promptCaps.audio = {};
    const sessionCaps: Record<string, unknown> = {
      prompt: promptCaps,
      mcp: { http: {}, sse: {} },
      delete: {},
      additionalDirectories: {},
    };
    if (this.canSetTitle()) sessionCaps.title = {};
    return {
      // Answers protocol version 2 to any `initialize`: a v2 agent cannot
      // speak v1 wire shapes. The negotiation fallbacks come from the v1
      // brain and from faults on the first socket, not from here.
      protocolVersion: 2,
      info: { name: 'mock-agent', title: 'opencode', version: '1.4.2' },
      capabilities: { session: sessionCaps },
      // The spec allows one or more auth methods; two exercise the count in
      // the UI. The terminal one imitates opencode's `auth login`: a client
      // that knows the agent's executable runs it with these args in an
      // interactive terminal — a browser knows neither, so it can only show
      // them.
      authMethods: [
        { id: 'login', type: 'agent', name: 'Mock login' },
        {
          id: 'terminal-login',
          type: 'terminal',
          name: 'Mock terminal login',
          description: 'Log in from a terminal',
          args: ['auth', 'login'],
        },
      ],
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
    return {
      sessionId,
      configOptions: this.configOptions(session),
      availableCommands: this.commands().map((c) => ({ type: 'command', ...c })),
    };
  }

  protected async loadSession(): Promise<unknown> {
    throw new RpcError(-32601, 'Method not found: session/load');
  }

  protected async resumeSession(params: unknown, attachment: PeerAttachment): Promise<unknown> {
    const session = this.getSession(params);
    if (!session) throw new RpcError(-32002, 'Session not found');
    if (session.childParent && !session.childParent.envelope) {
      // An announced child is not resumable.
      throw new RpcError(-32602, 'Not permitted for a subagent session');
    }
    attachment.opened.add(session.sessionId);
    this.emitStoredTitle(session, attachment);
    const replay = (params as { replayFrom?: unknown })?.replayFrom;
    if (replay) {
      for (const notification of session.history) {
        attachment.peer.notify(notification.method, notification.params);
      }
      // The parent's replay carries its announced children's history too; the
      // current announcements follow the replay marker and the response.
      this.replayChildHistory(session.sessionId, attachment);
      // The marker belongs to this replay: recorded into history it would
      // end every later replay early, at the stale marker.
      attachment.peer.notify('session/update', {
        sessionId: session.sessionId,
        update: { sessionUpdate: 'replay_complete' },
      });
    }
    this.update(session.sessionId, {
      sessionUpdate: 'state_update',
      state: session.running ? 'running' : 'idle',
    });
    setTimeout(() => this.emitCurrentSubagents(session, attachment), 0);
    return {
      configOptions: this.configOptions(session),
      availableCommands: this.commands().map((c) => ({ type: 'command', ...c })),
    };
  }

  protected async prompt(params: unknown, attachment: PeerAttachment): Promise<unknown> {
    const session = this.getSession(params);
    if (!session) throw new RpcError(-32002, 'Session not found');
    const result = (await this.promptCommon(params, attachment)) as Record<string, unknown>;
    const messageId = `msg_user_${this.promptSeq}`;
    return { messageId, ...result };
  }

  protected async setMode(): Promise<unknown> {
    throw new RpcError(-32601, 'Method not found: session/set_mode');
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
    this.recordNotification(sessionId, { method: 'session/update', params: { sessionId, update } });
  }

  /** v2-shaped read tool call for a child's short turn. */
  protected updateToolCall(push: (u: Record<string, unknown>) => void): void {
    push({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_scout',
      title: 'Read src/auth/login.test.ts',
      name: 'read',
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

  protected emitUserMessage(
    push: (u: Record<string, unknown>) => void,
    text: string,
    opts: { live: boolean },
  ): void {
    void opts;
    push({
      sessionUpdate: 'user_message',
      messageId: this.nextMessageId('user'),
      content: [{ type: 'text', text }],
    });
  }

  protected emitThought(
    push: (u: Record<string, unknown>) => void,
    text: string,
    opts: { live: boolean },
  ): void {
    void opts;
    push({
      sessionUpdate: 'agent_thought',
      messageId: this.nextMessageId('thought'),
      content: [{ type: 'text', text }],
    });
  }

  protected emitPlan(push: (u: Record<string, unknown>) => void, opts: { live: boolean }): void {
    void opts;
    push({
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: 'default',
        entries: [
          { content: 'Read the failing test', priority: 'high', status: 'completed' },
          {
            content: 'Locate the regression in `src/auth`',
            priority: 'high',
            status: 'in_progress',
          },
          { content: 'Fix and re-run the suite', priority: 'medium', status: 'pending' },
        ],
      },
    });
  }

  protected emitToolCalls(
    push: (u: Record<string, unknown>) => void,
    opts: { live: boolean },
  ): void {
    void opts;
    push({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_read',
      title: 'Read src/auth/login.ts',
      name: 'read',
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
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_edit',
      title: 'Edit src/auth/login.ts',
      name: 'edit',
      kind: 'edit',
      status: 'in_progress',
      locations: [{ path: '/home/user/agent-mission-control/src/auth/login.ts', line: 43 }],
      capabilities: { cancel: {} },
    });
    push({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_edit',
      status: 'completed',
      content: [
        {
          type: 'diff',
          changes: [
            { operation: 'modify', path: '/home/user/agent-mission-control/src/auth/login.ts' },
          ],
          patch: {
            format: 'git_patch',
            text: `--- a/src/auth/login.ts
+++ b/src/auth/login.ts
@@ -42,4 +42,5 @@ export function session(user: string, token: string) {
 export function login(user: string, token: string) {
-  if (!token) return null;
+  if (!user || !token) return null;
+  audit('login', user);
   return session(user, token);
 }`,
          },
        },
      ],
    });
    push({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_run',
      title: 'Run npm test',
      name: 'run',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'npm test', cwd: '/home/user/agent-mission-control' },
      capabilities: { cancel: {} },
    });
    // Streamed tool content, in two adjacent text chunks split mid code span;
    // joined, they read `Run `npm test``.
    push({
      sessionUpdate: 'tool_call_content_chunk',
      toolCallId: 'call_run',
      content: { type: 'text', text: 'Run ' },
    });
    push({
      sessionUpdate: 'tool_call_content_chunk',
      toolCallId: 'call_run',
      content: { type: 'text', text: '`npm test`' },
    });
  }

  protected override emitTerminalOutput(push: (u: Record<string, unknown>) => void): void {
    this.terminalSeq += 1;
    const terminalId = `term_${this.terminalSeq}`;
    push({
      sessionUpdate: 'terminal_update',
      terminalId,
      command: 'npm test',
      cwd: '/home/user/agent-mission-control',
    });
    const output = [
      '\x1b[32m> agent-mission-control@0.1.0 test\x1b[0m\n',
      '\x1b[2mvitest run\x1b[0m\n\n',
      '\x1b[32m✓\x1b[0m src/auth/login.test.ts (8 tests) \x1b[2m312ms\x1b[0m\n',
      '\x1b[32m✓\x1b[0m src/core/reducers (24 tests) \x1b[2m651ms\x1b[0m\n',
      '\rprogress 60%',
      '\rprogress 100%\n',
      '\nTest Files  \x1b[32m2 passed\x1b[0m (2)\n     Tests  \x1b[32m32 passed\x1b[0m (32)\n',
    ];
    for (const chunk of output) {
      push({ sessionUpdate: 'terminal_output_chunk', terminalId, data: toBase64(chunk) });
    }
    push({ sessionUpdate: 'terminal_update', terminalId, exitStatus: { exitCode: 0 } });
    push({ sessionUpdate: 'tool_call_update', toolCallId: 'call_run', status: 'completed' });
  }

  /**
   * The demo reply as a live model streams it: chunk boundaries fall mid
   * emphasis (`**What` + ` changed**`), inside the code fence and mid table
   * row (`| unit tests | 32` + ` passed |`), the way token boundaries do. A
   * client that renders each chunk as its own markdown document shows
   * fragments. The joined text is the message; replay history consolidates
   * it, the way real v2 agents rebuild turns for replay.
   */
  private static readonly agentReplyChunks: readonly string[] = [
    'The auth test is fixed.\n\n**What',
    ' changed**\n\n- `login()` now validates `user` as well as `token`\n- Added an audit log call\n\n```ts\nexport function login(user: string, token: string) {\n  if (!user ||',
    " !token) return null;\n  audit('login', user);\n  return session(user, token);\n}\n```\n\n| check | result |\n|---|---|\n| unit tests | 32",
    ' passed |\n| typecheck | clean |',
  ];

  protected emitAgentMessage(
    push: (u: Record<string, unknown>) => void,
    opts: { live: boolean },
  ): void {
    const text = FakeAgentV2.agentReplyChunks.join('');
    if (opts.live) {
      const messageId = this.nextMessageId('agent');
      for (const chunk of FakeAgentV2.agentReplyChunks) {
        push({
          sessionUpdate: 'agent_message_chunk',
          messageId,
          content: { type: 'text', text: chunk },
        });
      }
      return;
    }
    push({
      sessionUpdate: 'agent_message',
      messageId: this.nextMessageId('agent'),
      content: [{ type: 'text', text }],
    });
  }

  protected emitState(
    push: (u: Record<string, unknown>) => void,
    state: string,
    stopReason?: string,
  ): void {
    push({
      sessionUpdate: 'state_update',
      state,
      ...(stopReason && state === 'idle' ? { stopReason } : {}),
    });
  }

  protected override emitToolCallStart(push: (u: Record<string, unknown>) => void): void {
    push({
      sessionUpdate: 'tool_call_update',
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
    void stopReason;
    return {};
  }
}
