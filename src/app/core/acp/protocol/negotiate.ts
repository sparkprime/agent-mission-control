/**
 * Where a connection starts: `negotiate` opens the socket, runs `initialize`,
 * and returns the adapter for whichever protocol version the agent chose. The
 * client opens with v2 and falls back to v1 (details on `negotiate`). Neither
 * handshake advertises client filesystem or terminal support: a browser has
 * neither, v2 has no such client methods, and a v1 agent reads their absence as
 * unsupported.
 */
import type { AgentAdapter } from './agent';
import { V1Adapter } from './v1';
import { V2Adapter } from './v2';
import { RpcPeer } from '../transport/rpc-peer';
import { asObject } from './wire-helpers';
import { CHILD_UPDATES_META } from './subagents';
import type { Transport } from '../transport/transport';

const APP_NAME = 'agent-mission-control';
const APP_VERSION = '0.1.0';

/**
 * The agent cannot list sessions, so there is nothing to build projects from:
 * a project is derived from the working directories of listed sessions. The
 * connection is refused rather than shown empty.
 */
export class MissingSessionListError extends Error {
  constructor() {
    super('This agent cannot list sessions, which agent-mission-control requires');
    this.name = 'MissingSessionListError';
  }
}

/** The v2-shaped `initialize`; elicitation is the only client capability advertised. */
function v2InitializeParams(): Record<string, unknown> {
  return {
    protocolVersion: 2,
    info: { name: APP_NAME, title: 'Mission Control', version: APP_VERSION },
    capabilities: {
      elicitation: { form: {}, url: {} },
    },
  };
}

/**
 * The v1-shaped `initialize`. Besides elicitation it advertises the optional
 * v1 capabilities the UI can render (compaction, notices, boolean config
 * options, subagents, plans): a v1 agent sends those updates only to clients
 * that say they handle them. v2 needs no such flags.
 */
function v1InitializeParams(): Record<string, unknown> {
  return {
    protocolVersion: 1,
    clientInfo: { name: APP_NAME, version: APP_VERSION },
    clientCapabilities: {
      elicitation: { form: {}, url: {} },
      session: { compaction: {}, notices: {}, configOptions: { boolean: {} } },
      subagents: {},
      plan: {},
      _meta: {
        // Opts into opencode's child-session envelope (see `subagents.ts`);
        // agents that don't know the flag ignore it.
        [CHILD_UPDATES_META]: true,
      },
    },
  };
}

/**
 * Opens a transport and negotiates a version. First attempt: a v2-shaped
 * `initialize`. If the agent answers v2, that is the connection. If it answers
 * v1, an unrecognised version, an error, or times out, or the socket dies
 * before it answers, the socket is abandoned and a v1-shaped `initialize` is
 * sent on a fresh one: an agent that rejected the first request may well have
 * closed the socket, and one that answered v1 never saw a v1 `clientInfo`.
 * (If the second answer is v2 after all, that is used.) An unreachable
 * endpoint looks the same as a socket that dies, so it costs one more attempt
 * that fails the same way; the second attempt's failure is the connection's
 * error.
 *
 * Throws `MissingSessionListError`, with the adapter already disposed, if the
 * agent does not support `session/list`.
 *
 * `onStalePeer` is called with each peer abandoned along the way, just before
 * it is disposed.
 */
export async function negotiate(
  openTransport: () => Promise<Transport>,
  onStalePeer?: (peer: RpcPeer) => void,
): Promise<{ adapter: AgentAdapter; peer: RpcPeer }> {
  // Attempt 1: v2-shaped initialize.
  let transport = await openTransport();
  let peer = new RpcPeer(transport);
  try {
    const response = asObject(
      await peer.request('initialize', v2InitializeParams(), { timeoutMs: 15_000 }),
    );
    const version = normalizeVersion(response?.protocolVersion);
    if (version === 2) {
      return finish(new V2Adapter(peer, response ?? {}), peer);
    }
    if (version === 1) {
      // The agent speaks v1. It never saw a v1-shaped clientInfo, so retry
      // on a fresh socket for a full v1 handshake.
      onStalePeer?.(peer);
      peer.dispose();
    } else {
      // Unknown version: try the v1 handshake before giving up.
      onStalePeer?.(peer);
      peer.dispose();
    }
  } catch {
    onStalePeer?.(peer);
    peer.dispose();
  }

  // Attempt 2: v1-shaped initialize on a fresh socket.
  transport = await openTransport();
  peer = new RpcPeer(transport);
  const response = asObject(
    await peer.request('initialize', v1InitializeParams(), { timeoutMs: 15_000 }),
  );
  const version = normalizeVersion(response?.protocolVersion);
  if (version === 2) {
    return finish(new V2Adapter(peer, response ?? {}), peer);
  }
  return finish(new V1Adapter(peer, response ?? {}), peer);
}

/** The wire value is numeric; tolerate a string too. */
function normalizeVersion(value: unknown): 1 | 2 | null {
  if (value === 1 || value === '1') return 1;
  if (value === 2 || value === '2') return 2;
  return null;
}

function finish(adapter: AgentAdapter, peer: RpcPeer): { adapter: AgentAdapter; peer: RpcPeer } {
  if (!adapter.capabilities.session.list) {
    adapter.dispose();
    throw new MissingSessionListError();
  }
  return { adapter, peer };
}
