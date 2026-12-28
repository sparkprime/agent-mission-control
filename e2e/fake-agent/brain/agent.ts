import { RpcPeer } from '../../../src/app/core/acp/transport/rpc-peer';
import type { Transport } from '../../../src/app/core/acp/transport/transport';
import { RpcError } from '../../../src/app/core/acp/transport/wire';
import { PeerRegistry, type PeerAttachment } from './peers';
import { SEED_PROJECTS, SEED_SESSIONS } from './seed';

/**
 * The version-independent half of the fake agent: the seeded sessions, the
 * keyword-driven turn script, per-socket peer bookkeeping, permission and
 * elicitation requests, config options, and subagent delegation. `v1.ts` and
 * `v2.ts` supply what differs on the wire; the brain README has the overview.
 *
 * One brain serves every socket of its profile. Each `attach` creates a peer,
 * and the brain tracks per peer which sessions it has opened. `session/update`
 * goes to every peer that opened the session (so a second tab sees a turn
 * live, and a reloaded tab replays it), while permission and elicitation
 * requests go to the peer whose `session/prompt` is running. The class is
 * addressed by a `mock://e2e-<profile>` URL, which `FakeAgentV2` inspects to
 * tell `no-list` from `v2`.
 */

/**
 * Patches the advertised capabilities: `false` removes a capability, so
 * degraded scenarios do not each need a new profile.
 */
export interface CapabilityPatch {
  /** `false`: no image prompts (`prompt.image` is not advertised). */
  image?: boolean;
  /** `false`: no audio prompts. */
  audio?: boolean;
  /** `false`: the agent never sends `elicitation/create`. */
  elicitation?: boolean;
  /** `false`: no config options are advertised or returned. */
  configOptions?: boolean;
  /** `false`: no `session/set_title`; the title cannot be set. */
  setTitle?: boolean;
  /** `false`: `session/fork` is not advertised (cursors stay, on v2). */
  fork?: boolean;
}

export interface FakeAgentOptions {
  /** Initial capability patch; mutable later via `setCapabilityPatch`. */
  capabilities?: CapabilityPatch;
}

export interface MockSession {
  sessionId: string;
  cwd: string;
  title: string | null;
  updatedAt: string;
  history: WireNotification[];
  config: Record<string, unknown>;
  running: boolean;
  /**
   * Set on a subagent child: the parent that owns it, and whether it is an
   * opencode-style child (`envelope`: its events arrive wrapped in a vendor
   * envelope and it is an ordinary listed session) or a spec-conformant
   * announced child. See `runDelegation`.
   */
  childParent: { sessionId: string; envelope: boolean } | null;
  /** A child's foreground work is running until cancelled (announce script). */
  childRunning: boolean;
  /** Set when a `session/cancel` reached a busy child before its safety timeout. */
  cancelRequested: boolean;
  /**
   * Flagged by a spec: this session reports usage live but never records it
   * into history, the way real harnesses exist that never replay
   * `usage_update`. Seeded sessions record usage with the turn instead.
   */
  usageLiveOnly: boolean;
}

type WireNotification = { method: string; params: unknown };

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** UTF-8-safe base64 (btoa rejects characters above 0xFF). */
export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export abstract class FakeAgent {
  protected readonly peers = new PeerRegistry();
  protected readonly sessions = new Map<string, MockSession>();

  protected sessionSeq = 0;
  protected promptSeq = 0;
  /** Message id allocator: every message, scripted or live, gets a distinct id. */
  protected messageSeq = 0;
  private capPatch: CapabilityPatch;

  constructor(
    protected readonly url: string,
    options: FakeAgentOptions = {},
  ) {
    this.capPatch = options.capabilities ?? {};
    this.seedSessions();
  }

  // -- capability patch ------------------------------------------------------

  /** Patch the advertised capabilities; applies to the next `initialize`. */
  setCapabilityPatch(patch: CapabilityPatch): void {
    this.capPatch = patch;
  }

  protected hasImage(): boolean {
    return this.capPatch.image !== false;
  }

  protected hasAudio(): boolean {
    return this.capPatch.audio !== false;
  }

  protected canElicit(): boolean {
    return this.capPatch.elicitation !== false;
  }

  protected hasConfigOptions(): boolean {
    return this.capPatch.configOptions !== false;
  }

  /** `false` (capability patch): the agent rejects `session/set_title`. */
  protected canSetTitle(): boolean {
    return this.capPatch.setTitle !== false;
  }

  /** `false` (capability patch): no `session/fork` in the capabilities. */
  protected canFork(): boolean {
    return this.capPatch.fork !== false;
  }

  // -- attach ----------------------------------------------------------------

  attach(transport: Transport): PeerAttachment {
    const peer = new RpcPeer(transport);
    const attachment: PeerAttachment = { peer, opened: new Set(), initialized: false };
    this.peers.add(attachment);
    peer.onClose(() => this.peers.remove(attachment));
    const register = <P>(
      method: string,
      handler: (params: P, attachment: PeerAttachment) => unknown,
    ) => peer.onRequest(method, (params) => handler(params as P, attachment));
    register<unknown>('initialize', (p, a) => {
      a.initialized = true;
      return this.initialize(p);
    });
    register<unknown>('session/list', (p) => this.listSessions(p));
    register<unknown>('session/new', (p, a) => this.newSession(p, a));
    register<unknown>('session/load', (p, a) => this.loadSession(p, a));
    register<unknown>('session/resume', (p, a) => this.resumeSession(p, a));
    register<unknown>('session/prompt', (p, a) => this.prompt(p, a));
    register<unknown>('session/set_mode', (p) => this.setMode(p));
    register<unknown>('session/set_config_option', (p) => this.setConfigOption(p));
    register<unknown>('session/set_title', (p) => this.setTitle(p));
    register<unknown>('session/delete', (p) => this.deleteSession(p));
    register<unknown>('session/fork', (p, a) => this.forkSession(p, a));
    peer.onRequest('session/close', (p) => {
      // A spec-conformant agent refuses to close an announced child; an
      // envelope child is a normal session to its agent.
      const session = this.getSession(p);
      if (session?.childParent && !session.childParent.envelope) {
        throw new RpcError(-32602, 'Not permitted for a subagent session');
      }
      return {};
    });
    peer.onNotification('session/cancel', (p) => this.onSessionCancel(p));
    peer.onRequest('session/cancel', () => {
      // `session/cancel` is a notification in both versions; accepted here
      // defensively in case a client sends it as a request.
      return {};
    });
    // v2 only ever sends these (the capabilities say so), but the handler is
    // version-neutral: the call or terminal stops and is reported cancelled.
    peer.onRequest('tool_call/cancel', (p) => this.cancelToolCall(p));
    return attachment;
  }

  // -- abstract wire differences ---------------------------------------------

  protected abstract initialize(params: unknown): Promise<unknown>;
  protected abstract listSessions(params: unknown): Promise<unknown>;
  protected abstract loadSession(params: unknown, attachment: PeerAttachment): Promise<unknown>;
  protected abstract resumeSession(params: unknown, attachment: PeerAttachment): Promise<unknown>;
  protected abstract newSession(params: unknown, attachment: PeerAttachment): Promise<unknown>;
  protected abstract prompt(params: unknown, attachment: PeerAttachment): Promise<unknown>;
  protected abstract setMode(params: unknown): Promise<unknown>;
  protected abstract setConfigOption(params: unknown): Promise<unknown>;
  protected abstract deleteSession(params: unknown): Promise<unknown>;

  /** A delegation turn: see `FakeAgentWithSubagents`. */
  protected abstract runDelegation(
    session: MockSession,
    push: (u: Record<string, unknown>) => void,
    text: string,
  ): Promise<void>;

  /** `session/cancel`: ends a busy child's foreground work. */
  protected abstract onSessionCancel(params: unknown): void;

  /**
   * `tool_call/cancel` (v2): the agent stops the call and reports it
   * cancelled, the way one that advertises `tool_call/cancel` does.
   */
  protected cancelToolCall(params: unknown): unknown {
    const sessionId = (params as { sessionId?: string })?.sessionId ?? '';
    const toolCallId = (params as { toolCallId?: string })?.toolCallId ?? '';
    if (this.sessions.has(sessionId) && toolCallId) {
      this.update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'cancelled',
      });
    }
    return {};
  }

  /** Control: an announced child announces a child of its own; returns its id. */
  abstract debugAnnounceGrandchild(childSessionId: string, title: string): string | null;

  /** Control: an announced child reports `requires_action` on its parent's stream. */
  abstract debugChildRequiresInput(childSessionId: string): void;

  /** Version-specific session/update notification. */
  protected abstract update(sessionId: string, update: Record<string, unknown>): void;

  /** One FIFO queue per session: a prompt waits for the turn in front of it. */
  private readonly promptQueue = new Map<string, Promise<unknown>>();

  // -- session fork -------------------------------------------------------------

  /**
   * `session/fork`: copies the source's history into a new session. A
   * `cursorId` names the cut — this agent's cursors are
   * `cur_<position>_<entity id>`, so the cut is found by scanning the
   * recorded `cursor_update`s for the id and slicing the history at the
   * anchored entity (`before` excludes it, `after` includes it). Without a
   * cursor the whole history is copied, the way an agent that forks at the
   * latest position does. The source session and its cursors are untouched;
   * the copy's own cursors are the `cursor_update`s its history replays.
   */
  protected async forkSession(params: unknown, attachment: PeerAttachment): Promise<unknown> {
    void attachment;
    const source = this.getSession(params);
    if (!source) throw new RpcError(-32002, 'Session not found');
    if (source.childParent && !source.childParent.envelope) {
      // The parent owns a child's history; real adapters refuse too.
      throw new RpcError(-32602, 'Not permitted for a subagent session');
    }
    const cursorId = (params as { cursorId?: string | null })?.cursorId ?? null;
    let history = [...source.history];
    if (cursorId) {
      const cut = this.cursorCut(source, cursorId);
      if (cut === -1) throw new RpcError(-32602, `Invalid cursorId: ${cursorId}`);
      history = history.slice(0, cut);
    }
    const sessionId = this.nextSessionId();
    const forked = this.freshSession(sessionId, (params as { cwd?: string })?.cwd ?? source.cwd);
    // The copy's history is its own: a real agent re-stamps each replayed
    // notification with the new session's id, so the client's per-session
    // routing sees them. The update payloads are shared, not copied — the
    // brain never mutates a recorded update.
    forked.history = history.map((e) => ({
      method: e.method,
      params: { ...(e.params as Record<string, unknown>), sessionId },
    }));
    forked.config = { ...source.config };
    this.sessions.set(sessionId, forked);
    return this.forkResult(forked);
  }

  /** The fork response's version-specific extras, as on `session/new`. */
  protected abstract forkResult(session: MockSession): unknown;

  /**
   * Where a fork at `cursorId` cuts the history: the index of the anchored
   * entity's first notification (`before` excludes the entity), or one past
   * its last (`after` includes it — a live message arrives as several
   * chunks). -1 when no recorded cursor has the id, or its entity is not in
   * the history.
   */
  private cursorCut(session: MockSession, cursorId: string): number {
    // The cursor's anchor is nested in the update, as the wire shape has it.
    const anchor = (session.history
      .map((e) => (e.params as { update?: Record<string, unknown> })?.update)
      .find((u) => u?.sessionUpdate === 'cursor_update' && u?.cursorId === cursorId)?.anchor ??
      null) as {
      type?: string;
      position?: string;
      messageId?: string;
      toolCallId?: string;
      compactionId?: string;
    } | null;
    if (!anchor?.type) return -1;
    const field =
      anchor.type === 'tool_call'
        ? 'toolCallId'
        : anchor.type === 'compaction'
          ? 'compactionId'
          : 'messageId';
    const id = anchor[field];
    if (typeof id !== 'string') return -1;
    let first = -1;
    let last = -1;
    session.history.forEach((e, i) => {
      const u = (e.params as { update?: Record<string, unknown> })?.update;
      if (u?.sessionUpdate !== 'cursor_update' && u?.[field] === id) {
        if (first === -1) first = i;
        last = i;
      }
    });
    if (first === -1) return -1;
    return anchor.position === 'before' ? first : last + 1;
  }
  // -- test control -----------------------------------------------------------

  /** Control: does this agent know the session? */
  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /**
   * Control: a `session/update` to every attached socket that opened the
   * session; recorded into the session's history like any live update.
   */
  push(sessionId: string, update: Record<string, unknown>): void {
    this.update(sessionId, update);
  }

  /** Control: agent-initiated request on the socket running the session. */
  requestFrom(
    sessionId: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const peer = this.peers.peerForSession(sessionId);
    if (!peer) return Promise.resolve(null);
    return peer.request(method, { sessionId, ...params });
  }

  /** Control: the agent deleted this session behind our back. */
  debugDeleteSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /**
   * Control: seed more listed sessions into a working directory — rows with
   * no turns, openable but empty — so a spec can size a project's listing.
   * Listed like the seeded ones: paged, newest first by `updatedAt`.
   */
  debugAddSessions(sessions: { cwd: string; title: string; minutesAgo?: number }[]): void {
    for (const { cwd, title, minutesAgo = 0 } of sessions) {
      const sessionId = `sess_seed_${Math.random().toString(36).slice(2, 10)}`;
      this.sessions.set(sessionId, {
        sessionId,
        cwd,
        title,
        updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
        history: [],
        config: {},
        running: false,
        childParent: null,
        childRunning: false,
        cancelRequested: false,
        usageLiveOnly: false,
      });
    }
  }

  /** Control: script `turns` demo turns into a session's replay history. */
  debugAppendHistory(sessionId: string, turns: number): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    for (let i = 0; i < turns; i++) {
      this.scriptedHistory(session, `Turn ${i + 1}: fix the failing auth test.`);
    }
  }

  /**
   * Control: from now on this session's usage reports are live-only, never
   * recorded into history — a harness that never replays usage, for the
   * browser-side usage cache.
   */
  debugUsageLiveOnly(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) session.usageLiveOnly = true;
  }

  // -- shared script -----------------------------------------------------------

  protected seedSessions(): void {
    // Newest first, as `session/list` orders them. Every session carries a
    // replayable conversation: real agents have history in most of their
    // listed sessions, and an empty one is deleted when the user leaves it.
    for (let i = 0; i < SEED_SESSIONS.length; i++) {
      const project = SEED_PROJECTS[i % SEED_PROJECTS.length];
      const sessionId = `sess_${(i + 1).toString().padStart(2, '0')}_${Math.random().toString(36).slice(2, 6)}`;
      const session: MockSession = {
        sessionId,
        cwd: project.cwd,
        title: SEED_SESSIONS[i].title,
        updatedAt: new Date(Date.now() - i * 47 * 60_000).toISOString(),
        history: [],
        config: {},
        running: false,
        childParent: null,
        childRunning: false,
        cancelRequested: false,
        usageLiveOnly: false,
      };
      this.scriptedHistory(session, SEED_SESSIONS[i].prompt);
      this.sessions.set(sessionId, session);
    }
  }

  private scriptedHistory(session: MockSession, userText: string): void {
    const history: WireNotification[] = [];
    const push = (update: Record<string, unknown>) =>
      history.push({
        method: 'session/update',
        params: { sessionId: session.sessionId, update },
      });
    this.scriptTurn(session.sessionId, userText, push, false);
    // A finished turn ends with the agent's usage report, and it is recorded
    // with the turn: a loaded session restores its context usage immediately
    // instead of showing nothing until the next live turn ends.
    this.emitUsage(push);
    session.history.push(...history);
  }

  /**
   * The context usage report that ends a turn, with randomised numbers.
   * Recorded into history with the turn, so replay restores it.
   */
  protected emitUsage(push: (u: Record<string, unknown>) => void): void {
    push({
      sessionUpdate: 'usage_update',
      used: 38000 + Math.floor(Math.random() * 4000),
      size: 200000,
      cost: { amount: 0.041 + Math.random() * 0.01, currency: 'USD' },
    });
  }

  /** The full demo turn, shared between versions via `push`. */
  protected scriptTurn(
    sessionId: string,
    userText: string,
    push: (update: Record<string, unknown>) => void,
    live: boolean,
  ): void {
    const opts = { live };
    this.emitUserMessage(push, userText, opts);
    this.emitThought(
      push,
      'Let me look at the failing test first to understand what changed.',
      opts,
    );
    this.emitPlan(push, opts);
    this.emitToolCalls(push, opts);
    this.emitAgentMessage(push, opts);
    if (live) this.emitState(push, 'idle', 'end_turn');
  }

  protected abstract emitUserMessage(
    push: (u: Record<string, unknown>) => void,
    text: string,
    opts: { live: boolean },
  ): void;
  protected abstract emitThought(
    push: (u: Record<string, unknown>) => void,
    text: string,
    opts: { live: boolean },
  ): void;
  protected abstract emitPlan(
    push: (u: Record<string, unknown>) => void,
    opts: { live: boolean },
  ): void;
  protected abstract emitToolCalls(
    push: (u: Record<string, unknown>) => void,
    opts: { live: boolean },
  ): void;
  protected abstract emitAgentMessage(
    push: (u: Record<string, unknown>) => void,
    opts: { live: boolean },
  ): void;
  protected abstract emitState(
    push: (u: Record<string, unknown>) => void,
    state: string,
    stopReason?: string,
  ): void;

  /**
   * A tool call that starts and never ends, in this version's wire shape: the
   * `abandon` script's unfinished work. Recorded into history like any live
   * update, so a replay ends on it too.
   */
  protected abstract emitToolCallStart(push: (u: Record<string, unknown>) => void): void;

  protected recordNotification(sessionId: string, notification: WireNotification): void {
    const session = this.sessions.get(sessionId);
    const updateKind = (notification.params as { update?: { sessionUpdate?: string } })?.update
      ?.sessionUpdate;
    // Notices are live-only, never recorded into history. A session flagged
    // `usageLiveOnly` treats its usage reports the same way: live only, never
    // replayed, the way real harnesses exist that never replay usage.
    if (
      session &&
      updateKind !== 'notice' &&
      !(updateKind === 'usage_update' && session.usageLiveOnly)
    ) {
      session.history.push(notification);
    }
    // Every socket that opened this session gets the update.
    for (const a of this.peers.attachments) {
      if (a.opened.has(sessionId)) a.peer.notify(notification.method, notification.params);
    }
  }

  protected getSession(params: unknown): MockSession | null {
    const id = (params as { sessionId?: string })?.sessionId ?? '';
    return this.sessions.get(id) ?? null;
  }

  /**
   * A fresh message id per message, as real agents never reuse one: scripted
   * replay turns and live turns all draw from one sequence, so a long history
   * replays as many distinct messages instead of collapsing into one entity
   * per role.
   */
  protected nextMessageId(role: string): string {
    this.messageSeq += 1;
    return `msg_${role}_${this.messageSeq}`;
  }

  protected nextSessionId(): string {
    this.sessionSeq += 1;
    return `sess_new_${this.sessionSeq}_${Math.random().toString(36).slice(2, 6)}`;
  }

  // -- shared request handlers ---------------------------------------------------

  /**
   * A real agent restores the session's title on open, through
   * `session_info_update`.
   */
  protected emitStoredTitle(session: MockSession, attachment: PeerAttachment): void {
    if (session.title === null) return;
    attachment.peer.notify('session/update', {
      sessionId: session.sessionId,
      update: {
        sessionUpdate: 'session_info_update',
        title: session.title,
        updatedAt: session.updatedAt,
      },
    });
  }

  /**
   * `session/set_title`: persists the title and returns the stored form. Real
   * agents may normalise it, so this does: surrounding whitespace trimmed,
   * inner runs collapsed, over-long titles truncated, and an empty result
   * rejected. The change is also broadcast to every socket that opened
   * the session, as a client-independent agent would; the client must not
   * depend on that notification, the response is authoritative.
   */
  protected async setTitle(params: unknown): Promise<unknown> {
    const session = this.getSession(params);
    if (!session) throw new RpcError(-32002, 'Session not found');
    if (session.childParent && !session.childParent.envelope) {
      // The parent labels its announced children; the child's own title is
      // not the client's to change.
      throw new RpcError(-32602, 'Not permitted for a subagent session');
    }
    const raw = (params as { title?: unknown })?.title;
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new RpcError(-32602, 'Title must not be empty.');
    }
    const title = raw.trim().replace(/\s+/g, ' ').slice(0, 64);
    session.title = title;
    this.update(session.sessionId, {
      sessionUpdate: 'session_info_update',
      title,
      updatedAt: session.updatedAt,
    });
    return { title };
  }

  /**
   * The turn script both versions share, driven by keywords in the prompt text
   * (substring matches, so "failing" also matches `fail`), checked in this
   * order:
   *
   * - `subagent` / `delegate`: a delegation turn, see `runDelegation`.
   * - `fail`: the turn ends with an error notice.
   * - `abandon`: a tool call is streamed as running and never given its
   *   final update — a harness that goes quiet — so the turn ends with
   *   unfinished work behind it.
   * - `elicit`, when elicitation is not patched away: an elicitation form
   *   instead of the tool calls.
   * - anything else: thinking, a plan, tool calls, a permission request on
   *   every such turn (rejecting it cancels the command and ends the turn),
   *   terminal output (v2 only), more thinking, a streamed reply, a new title
   *   from the prompt text, and a usage report.
   *
   * A prompt that arrives while the session is busy waits in order, the way
   * an agent that queues prompts does (v2's promise to the client): the
   * running turn finishes first. The queue is per session.
   *
   * The delays between steps are real time, so turns take a couple of seconds
   * plus any wait at the permission card.
   */
  protected async promptCommon(params: unknown, attachment: PeerAttachment): Promise<unknown> {
    const session = this.getSession(params);
    if (!session) throw new RpcError(-32002, 'Session not found');
    // The client cannot give an announced child work; an envelope child is a
    // normal session to its agent.
    if (session.childParent && !session.childParent.envelope) {
      throw new RpcError(-32602, 'Not permitted for a subagent session');
    }
    // A prompt that arrives while the session is busy waits in order, the way
    // an agent that queues prompts does (v2's promise to the client): the
    // running turn finishes first.
    const previous = this.promptQueue.get(session.sessionId) ?? Promise.resolve();
    const turn = previous.then(() => this.promptTurn(session, params, attachment));
    // A failed turn must not poison the queue behind it.
    this.promptQueue.set(
      session.sessionId,
      turn.catch(() => undefined),
    );
    return turn;
  }

  /** One queued turn of the script. */
  private async promptTurn(
    session: MockSession,
    params: unknown,
    attachment: PeerAttachment,
  ): Promise<unknown> {
    const prompt = (params as { prompt?: { type: string; text?: string }[] })?.prompt ?? [];
    const text = prompt.find((b) => b.type === 'text')?.text ?? '';
    const peer = attachment.peer;
    this.peers.beginPrompt(session.sessionId, peer);
    try {
      session.running = true;
      this.promptSeq += 1;
      const turn = this.promptSeq;

      if (/subagent|delegate/.test(text)) {
        // The child runs inside the parent's prompt, the way both real
        // harnesses do it.
        const push = (u: Record<string, unknown>) => this.update(session.sessionId, u);
        this.emitState(push, 'running');
        await delay(200);
        this.emitUserMessage(push, text, { live: true });
        await delay(250);
        await this.runDelegation(session, push, text);
        await delay(150);
        this.emitAgentMessage(push, { live: true });
        this.emitState(push, 'idle', 'end_turn');
        return this.promptResult(undefined, 'end_turn');
      }

      if (/fail/.test(text)) {
        await delay(120);
        this.emitState((u) => this.update(session.sessionId, u), 'running');
        await delay(200);
        this.update(session.sessionId, {
          sessionUpdate: 'notice',
          severity: 'error',
          title: 'Model provider error',
          description: 'The upstream provider returned 500.',
        });
        this.emitState((u) => this.update(session.sessionId, u), 'idle', 'error');
        return this.promptResult(undefined, 'end_turn');
      }

      const push = (u: Record<string, unknown>) => this.update(session.sessionId, u);
      this.emitState(push, 'running');
      await delay(150);
      this.emitUserMessage(push, text, { live: true });

      if (/abandon/.test(text)) {
        // The call starts, streams nothing further, and the turn simply
        // ends: a harness that never sends a call's final update.
        await delay(250);
        this.emitThought(push, 'Watching the suite while it re-runs.', { live: true });
        await delay(200);
        this.emitToolCallStart(push);
        await delay(250);
        this.emitAgentMessage(push, { live: true });
        this.emitState(push, 'idle', 'end_turn');
        return this.promptResult(undefined, 'end_turn');
      }
      await delay(250);
      this.emitThought(push, 'Let me look at the failing test first to understand what changed.', {
        live: true,
      });
      await delay(250);
      this.emitPlan(push, { live: true });
      await delay(200);

      if (this.canElicit() && /elicit/.test(text)) {
        const elicitation = (await this.requestElicitation(session.sessionId)) as {
          action?: string;
        } | null;
        void elicitation;
        this.emitAgentMessage(push, { live: true });
        this.emitState(push, 'idle', 'end_turn');
        return this.promptResult(undefined, 'end_turn');
      }

      this.emitToolCalls(push, { live: true });
      const wantsPermission = true;
      if (wantsPermission) {
        await delay(100);
        const decision = (await this.requestPermission(session.sessionId, turn)) as {
          outcome?: { outcome?: string; optionId?: string };
        } | null;
        if (
          decision?.outcome?.outcome === 'selected' &&
          String(decision.outcome.optionId).startsWith('reject')
        ) {
          this.update(session.sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_run',
            status: 'cancelled',
          });
          this.emitAgentMessage(push, { live: true });
          this.emitState(push, 'idle', 'end_turn');
          return this.promptResult(undefined, 'end_turn');
        }
      }
      await delay(200);
      this.emitTerminalOutput(push);
      await delay(300);
      // A second thought after the tool calls: real agents think between steps.
      this.emitThought(push, 'The fix looks right; let me verify the suite passes.', {
        live: true,
      });
      await delay(250);
      this.emitAgentMessage(push, { live: true });
      this.update(session.sessionId, {
        sessionUpdate: 'session_info_update',
        title: text.length > 4 ? text.slice(0, 42) : session.title,
        updatedAt: new Date().toISOString(),
      });
      this.emitUsage((u) => this.update(session.sessionId, u));
      this.emitState(push, 'idle', 'end_turn');
      return this.promptResult(undefined, 'end_turn');
    } finally {
      session.running = false;
      this.peers.endPrompt(session.sessionId, peer);
    }
  }

  protected async requestPermission(sessionId: string, turn: number): Promise<unknown> {
    const peer = this.peers.peerForSession(sessionId);
    if (!peer) return { outcome: { outcome: 'cancelled' } };
    return peer.request('session/request_permission', {
      sessionId,
      title: 'Run `npm test`?',
      description: 'The command runs in your project and may write files.',
      subject: { type: 'command', command: 'npm test' },
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow_always', name: 'Always allow tests', kind: 'allow_always' },
        { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
      ],
      _meta: { turn },
    });
  }

  protected async requestElicitation(sessionId: string): Promise<unknown> {
    const peer = this.peers.peerForSession(sessionId);
    if (!peer) return { action: 'cancel' };
    return peer.request('elicitation/create', {
      sessionId,
      // Carried so an out-of-band `elicitation/complete` can name it.
      elicitationId: 'eli_framework',
      mode: 'form',
      message: 'Which test framework should the scaffold use?',
      requestedSchema: {
        type: 'object',
        properties: {
          framework: {
            type: 'string',
            title: 'Framework',
            description: 'Used for the generated test files.',
            oneOf: [
              { const: 'vitest', title: 'Vitest' },
              { const: 'jest', title: 'Jest' },
            ],
          },
          coverage: { type: 'boolean', title: 'Enable coverage' },
        },
        required: ['framework'],
      },
    });
  }

  protected abstract promptResult(messageId: string | undefined, stopReason: string): unknown;

  protected emitTerminalOutput(push: (u: Record<string, unknown>) => void): void {
    void push;
  }

  /**
   * The scripted option list, with the values the session itself has set
   * through `session/set_config_option` (or, on v1, `session/set_mode`)
   * reflected back, so a change round-trips instead of reverting to the
   * scripted default. A session that has set nothing — a new one — starts
   * at the scripted defaults, the way a real agent starts at its configured
   * ones, not at whatever another session picked.
   */
  protected configOptions(session?: MockSession | null): Record<string, unknown>[] {
    if (!this.hasConfigOptions()) return [];
    return [
      {
        configId: 'mode',
        id: 'mode',
        name: 'Mode',
        category: 'mode',
        type: 'select',
        currentValue: 'build',
        options: [
          { value: 'build', name: 'Build' },
          { value: 'plan', name: 'Plan' },
        ],
      },
      {
        configId: 'model',
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'claude-sonnet-4',
        options: [
          {
            groupId: 'current',
            group: 'current',
            name: 'Current',
            options: [
              {
                value: 'claude-sonnet-4',
                name: 'Sonnet 4',
                description: 'Balanced quality and speed.',
              },
              { value: 'claude-opus-4', name: 'Opus 4', description: 'Highest quality, slower.' },
            ],
          },
          {
            groupId: 'other',
            group: 'other',
            name: 'Other',
            options: [{ value: 'gpt-5', name: 'GPT-5' }],
          },
        ],
      },
      {
        configId: 'effort',
        id: 'effort',
        name: 'Effort',
        category: 'thought_level',
        type: 'select',
        currentValue: 'medium',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
      {
        configId: 'auto_compact',
        id: 'auto_compact',
        name: 'Auto-compact',
        category: 'context',
        type: 'boolean',
        currentValue: true,
      },
    ].map((option) => {
      const set = session?.config[String(option.configId)];
      return set === undefined ? option : { ...option, currentValue: set };
    });
  }

  protected commands(): Record<string, unknown>[] {
    return [
      { name: 'init', description: 'Initialize a new project', input: { hint: 'template name' } },
      { name: 'plan', description: 'Create an execution plan for a goal', input: { hint: 'goal' } },
      { name: 'compact', description: 'Compact the conversation context' },
    ];
  }

  protected modes(session?: MockSession | null): unknown {
    return {
      currentModeId: session?.config['mode'] ?? 'build',
      availableModes: [
        { id: 'build', name: 'Build' },
        { id: 'plan', name: 'Plan' },
      ],
    };
  }

  protected async commonNewSession(
    params: unknown,
    attachment: PeerAttachment,
  ): Promise<{ sessionId: string; cwd: string; session: MockSession }> {
    const cwd = (params as { cwd?: string })?.cwd ?? '/home/user/project';
    const sessionId = this.nextSessionId();
    const session = this.freshSession(sessionId, cwd);
    this.sessions.set(sessionId, session);
    attachment.opened.add(sessionId);
    return { sessionId, cwd, session };
  }

  protected freshSession(sessionId: string, cwd: string): MockSession {
    return {
      sessionId,
      cwd,
      title: null,
      updatedAt: new Date().toISOString(),
      history: [],
      config: {},
      running: false,
      childParent: null,
      childRunning: false,
      cancelRequested: false,
      usageLiveOnly: false,
    };
  }
}
