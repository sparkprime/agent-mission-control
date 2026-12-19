import { delay, FakeAgent, type MockSession } from './agent';
import type { PeerAttachment } from './peers';

/**
 * The subagent half of the fake agent: `delegate` and `subagent` turns, the
 * children they create, and what a replay or a load sends for them. It sits
 * between `FakeAgent` and the two wire versions, which supply how a child's
 * work looks on the wire (`updateToolCall`).
 */
export abstract class FakeAgentWithSubagents extends FakeAgent {
  /**
   * Control: an announced child announces a child of its own. The patch is
   * recorded into the child's history, which a replay of the root replays,
   * and goes live to the root's sockets. Returns the grandchild's id.
   */
  override debugAnnounceGrandchild(childSessionId: string, title: string): string | null {
    const child = this.sessions.get(childSessionId);
    if (!child?.childParent || child.childParent.envelope) return null;
    const grandchild = this.createChildSession(child, title, 'announce');
    grandchild.childRunning = true;
    this.emitChildUpdate(child, {
      sessionUpdate: 'subagent_update',
      sessionId: grandchild.sessionId,
      title,
      capabilities: { cancel: {} },
      state: { state: 'running' },
    });
    return grandchild.sessionId;
  }

  override debugChildRequiresInput(childSessionId: string): void {
    const child = this.sessions.get(childSessionId);
    if (!child?.childParent || child.childParent.envelope) return;
    const parent = this.sessions.get(child.childParent.sessionId);
    if (!parent) return;
    this.emitSubagentPatch(parent, {
      sessionId: child.sessionId,
      state: { state: 'requires_action' },
    });
  }

  // -- subagent delegation -----------------------------------------------------

  protected childrenOf(parentSessionId: string): MockSession[] {
    return [...this.sessions.values()].filter((s) => s.childParent?.sessionId === parentSessionId);
  }

  /** A child session of `parent`; `mode` as described on `runDelegation`. */
  protected createChildSession(
    parent: MockSession,
    title: string,
    mode: 'announce' | 'envelope',
  ): MockSession {
    const sessionId = this.nextSessionId();
    const child = this.freshSession(sessionId, parent.cwd);
    child.title = title;
    child.childParent = { sessionId: parent.sessionId, envelope: mode === 'envelope' };
    this.sessions.set(sessionId, child);
    return child;
  }

  /**
   * Emits one update for a child session: recorded into the child's history
   * (a parent replay also replays the child's), and sent live — plain
   * `session/update` for a spec-conformant child, wrapped in the vendor
   * envelope for an envelope child — to every socket that opened its parent
   * (child events are delivered automatically; no child load is sent).
   */
  protected emitChildUpdate(child: MockSession, update: Record<string, unknown>): void {
    const parent = child.childParent;
    if (!parent) return;
    if (update.sessionUpdate !== 'notice') {
      child.history.push({
        method: 'session/update',
        params: { sessionId: child.sessionId, update },
      });
    }
    for (const a of this.peers.attachments) {
      if (!a.opened.has(parent.sessionId)) continue;
      if (parent.envelope) {
        a.peer.notify('opencode/session/child_update', {
          rootSessionId: parent.sessionId,
          childSessionId: child.sessionId,
          parentSessionId: parent.sessionId,
          depth: 1,
          title: child.title,
          type: 'update',
          update,
        });
      } else {
        a.peer.notify('session/update', { sessionId: child.sessionId, update });
      }
    }
  }

  /** A `subagent_update` patch on the parent (recorded + replayed with it). */
  protected emitSubagentPatch(parent: MockSession, patch: Record<string, unknown>): void {
    this.update(parent.sessionId, {
      sessionUpdate: 'subagent_update',
      ...patch,
    });
  }

  /**
   * The delegation turn. Three real-agent behaviours, chosen by prompt text:
   *
   * - "subagent" runs the spec-conformant announcement flow: `subagent_update`
   *   on the parent, the child absent from `session/list`, the client barred
   *   from every method but `session/cancel`, and the child busy until that
   *   cancel arrives.
   * - "delegate" deliberately imitates opencode: the delegation is one
   *   `subagent` tool call on the parent whose recorded output names the child,
   *   the child is an ordinary listed and loadable session, and its updates
   *   arrive live only, wrapped in the vendor `opencode/session/child_update`
   *   envelope.
   * - "background subagent" runs the announcement flow but ends the parent's
   *   turn without waiting: the child keeps its running state behind the
   *   ended turn, until cancelled or the same safety timeout.
   */
  protected override async runDelegation(
    session: MockSession,
    push: (u: Record<string, unknown>) => void,
    text: string,
  ): Promise<void> {
    const announce = /subagent/.test(text);
    const child = this.createChildSession(
      session,
      'Scout the failing test',
      announce ? 'announce' : 'envelope',
    );

    if (!announce) {
      // opencode-style: the delegation is one tool call on the parent; the
      // child id is in its recorded input/output (the generic inference
      // source) and its updates arrive through the vendor envelope.
      this.update(session.sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_sub',
        name: 'subagent',
        title: 'subagent',
        kind: 'think',
        status: 'pending',
        locations: [],
      });
      this.update(session.sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_sub',
        status: 'in_progress',
        rawInput: {
          agent: 'explore',
          description: child.title!,
          prompt: 'Scout the failing auth test and report what you find.',
        },
      });
      this.update(session.sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_sub',
        status: 'completed',
        locations: [],
        rawInput: {
          agent: 'explore',
          description: child.title!,
          prompt: 'Scout the failing auth test and report what you find.',
        },
        rawOutput: {
          metadata: { sessionID: child.sessionId, status: 'running', truncated: false },
        },
      });
      this.emitChildStatus(child, 'created');
      this.emitChildStatus(child, 'running');
      // The child's whole short turn is emitted synchronously, before the
      // prompt response: a client that loads the child mid-turn would
      // otherwise receive its history twice — once live through the
      // envelope and once in the replay — and double-apply it.
      this.emitChildWork(child);
      this.emitChildStatus(child, 'completed');
      child.childRunning = false;
      return;
    }

    // Spec-conformant: announce the child on the parent (recorded into the
    // parent's history, so a replay restores the association), mirror its
    // state, report the incoming message in the child's transcript, then let
    // the child work.
    this.emitSubagentPatch(session, {
      sessionId: child.sessionId,
      title: child.title,
      description: 'Scouts the failing auth test and reports back.',
      capabilities: { cancel: {} },
      cwd: session.cwd,
    });
    child.childRunning = true;
    this.emitSubagentPatch(session, {
      sessionId: child.sessionId,
      state: { state: 'running' },
    });
    this.emitChildUpdate(child, {
      sessionUpdate: 'session_message',
      messageId: this.nextMessageId('session'),
      senderSessionId: session.sessionId,
      recipientSessionId: child.sessionId,
      content: [{ type: 'text', text: 'Scout the failing auth test and report back.' }],
    });
    await delay(150);
    this.emitChildWork(child);
    this.emitChildState(child, 'running');
    // The child stays busy until cancelled (`session/cancel` with the child's
    // id is the one control a client has over an announced child); a safety
    // timeout ends the run if no cancel ever comes. 20 s, not 30: the run has
    // to end well inside the suite's 30 s settle deadline, or a spec that
    // never cancels fails its own `settled()` while the timeout is still
    // running. A background turn does not await the run: the parent's turn is
    // over and the child outlives it.
    const run = this.childRunsUntilCancelled(session, child);
    if (/background/.test(text)) return;
    await run;
  }

  /**
   * The announced child's run: resolves on `session/cancel` or the 20 s
   * safety timeout, then reports the child idle on its own stream and the
   * parent's announcement.
   */
  private childRunsUntilCancelled(session: MockSession, child: MockSession): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.childWaiters.delete(child.sessionId);
        resolve();
      }, 20_000);
      this.childWaiters.set(child.sessionId, () => {
        clearTimeout(timer);
        this.childWaiters.delete(child.sessionId);
        resolve();
      });
    }).then(() => {
      const cancelled = child.cancelRequested;
      child.childRunning = false;
      this.emitChildState(child, 'idle', cancelled ? 'cancelled' : 'end_turn');
      this.emitSubagentPatch(session, {
        sessionId: child.sessionId,
        state: { state: 'idle', stopReason: cancelled ? 'cancelled' : 'end_turn' },
      });
    });
  }

  /** Vendor-envelope status for an envelope child (live only, never recorded). */
  private emitChildStatus(child: MockSession, status: string): void {
    const parent = child.childParent;
    if (!parent?.envelope) return;
    for (const a of this.peers.attachments) {
      if (!a.opened.has(parent.sessionId)) continue;
      a.peer.notify('opencode/session/child_update', {
        rootSessionId: parent.sessionId,
        childSessionId: child.sessionId,
        parentSessionId: parent.sessionId,
        depth: 1,
        title: child.title,
        type: 'status',
        status,
      });
    }
  }

  /** The child's own foreground state, in its version's update shape. */
  private emitChildState(child: MockSession, state: string, stopReason?: string): void {
    if (!child.childParent || child.childParent.envelope) {
      // v1 has no state notifications; envelope children report by status.
      return;
    }
    this.emitState((u) => this.emitChildUpdate(child, u), state, stopReason);
  }

  /** One short child turn: a thought and a read. */
  private emitChildWork(child: MockSession): void {
    const push = (u: Record<string, unknown>) => this.emitChildUpdate(child, u);
    this.emitThought(push, 'Scouting: the auth test fails on the token check.', { live: true });
    this.updateToolCall(push);
  }

  /** Version-shaped read tool call on the child. */
  protected abstract updateToolCall(push: (u: Record<string, unknown>) => void): void;

  /** Resolvers for children waiting on `session/cancel`. */
  private readonly childWaiters = new Map<string, () => void>();

  /** `session/cancel` notification: ends a busy child's foreground work. */
  protected override onSessionCancel(params: unknown): void {
    const sessionId = (params as { sessionId?: string })?.sessionId ?? '';
    const session = this.sessions.get(sessionId);
    if (!session || !session.childParent) return;
    session.cancelRequested = true;
    this.childWaiters.get(sessionId)?.();
  }

  /**
   * Current announcements for a parent's children, sent after a load/resume
   * response: only a patch after the replay boundary is current, as replayed
   * capabilities and states are history.
   */
  protected emitCurrentSubagents(parent: MockSession, attachment: PeerAttachment): void {
    for (const child of this.childrenOf(parent.sessionId)) {
      if (child.childParent?.envelope) continue;
      attachment.peer.notify('session/update', {
        sessionId: parent.sessionId,
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: child.sessionId,
          title: child.title,
          ...(child.childParent && !child.childParent.envelope
            ? { capabilities: { cancel: {} } }
            : {}),
          state: child.childRunning
            ? { state: 'running' }
            : { state: 'idle', stopReason: child.cancelRequested ? 'cancelled' : 'end_turn' },
        },
      });
    }
  }

  /** Replays a parent's children's history to a socket that loaded the parent. */
  protected replayChildHistory(parentId: string, attachment: PeerAttachment): void {
    for (const child of this.childrenOf(parentId)) {
      if (child.childParent?.envelope) continue; // envelope children load like normal sessions
      for (const notification of child.history) {
        attachment.peer.notify(notification.method, notification.params);
      }
    }
  }
}
