# core/acp

Everything the app knows about the Agent Client Protocol, and the only code that sees wire formats. It turns a WebSocket URL into a connected agent whose behaviour, in whichever protocol version it speaks, is described by one model. `core/state` is its one consumer.

```
transport/   JSON-RPC messages over a socket; knows no ACP methods
protocol/    ACP v1 and v2: negotiation, adapters, wire → model
model/       the normalised, version-independent vocabulary
```

Dependencies run `protocol → transport` and `protocol → model`; `transport` and `model` do not depend on each other. The way in is `negotiate` in `protocol/negotiate.ts`, which returns an `AgentAdapter` (`protocol/agent.ts`). From then on the caller sees the adapter, its `SessionApi`, and model types, and never a raw message or the negotiated version. When a socket closes the adapter is finished; reconnecting means negotiating again.

ACP is the only protocol the app speaks, and there is no protocol-neutral layer below the model. ACP's own vocabulary (sessions, content blocks, tool calls, plans, permission requests, extensible unions, `_`-prefixed extension methods, `_meta`) is open enough to describe agents that do not edit code, and a neutral layer would only have to track ACP while hiding parts of it.

## What the app needs from an agent

- An ACP endpoint on a `ws://` or `wss://` URL, with the framing and authentication assumptions in `transport/`.
- `session/list`. This is the one hard requirement: projects are derived from the listed sessions' working directories, so an agent that cannot list sessions is refused at connection time.
- Nothing else. Every other method, content type and feature is optional and is reported through `AgentCapabilities`; the UI offers only what the capabilities show.

## What agents are like

- **Harnesses vary.** Agents wrapped around Claude Code or Codex are third-party adapters and may lack listing, resume or config options, or send sparse tool metadata. This is why nothing outside this directory is written for a particular agent, and why unknown or thin data has a generic rendering. Where an adapter does work around a specific agent, it says so at the point of the workaround (`protocol/subagents.ts` for opencode's child sessions, for one).
- **v2 is a draft.** Its wire format may change; `protocol/v2.ts` is the only place that follows it. The unstable parts this app tracks are cursors and `session/fork` (both RFDs), kept behind the `session.fork` capability and the cursor's own. v1 is what most agents speak today, and `protocol/v1.ts` carries the work of making it look like v2, including what v1 cannot tell a client.
- **The agent may outlive the socket, or not.** Whether a turn survives a closed tab depends on how the server wraps the agent process. Nothing here assumes either.
