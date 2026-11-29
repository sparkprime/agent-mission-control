import type { RpcPeer } from '../../../src/app/core/acp/transport/rpc-peer';

/** One attached socket's state. */
export interface PeerAttachment {
  readonly peer: RpcPeer;
  /** Sessions this socket has opened (`session/new`, `session/load`, `session/resume`). */
  readonly opened: Set<string>;
  /** Set once this socket completed an `initialize`. */
  initialized: boolean;
}

/**
 * The sockets attached to one brain, and which of them is running a prompt.
 * `session/update` goes to every socket that opened the session; an
 * agent-initiated request goes to `peerForSession`.
 */
export class PeerRegistry {
  readonly attachments: PeerAttachment[] = [];
  /** Sockets currently running a `session/prompt`, per session. */
  private readonly promptPeers = new Map<string, Set<RpcPeer>>();

  add(attachment: PeerAttachment): void {
    this.attachments.push(attachment);
  }

  remove(attachment: PeerAttachment): void {
    const i = this.attachments.indexOf(attachment);
    if (i >= 0) this.attachments.splice(i, 1);
  }

  /** The socket running a `session/prompt` for a session, else any socket that opened it. */
  peerForSession(sessionId: string): RpcPeer | null {
    const running = this.promptPeers.get(sessionId);
    if (running && running.size > 0) return [...running][0];
    for (const a of this.attachments) if (a.opened.has(sessionId)) return a.peer;
    return this.attachments[0]?.peer ?? null;
  }

  beginPrompt(sessionId: string, peer: RpcPeer): void {
    let running = this.promptPeers.get(sessionId);
    if (!running) {
      running = new Set();
      this.promptPeers.set(sessionId, running);
    }
    running.add(peer);
  }

  endPrompt(sessionId: string, peer: RpcPeer): void {
    this.promptPeers.get(sessionId)?.delete(peer);
  }
}
