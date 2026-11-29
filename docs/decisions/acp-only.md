# ACP only, and why that is not a limitation

## Context

Mission Control is a UI for coding agents, so it would be natural to ask whether it should sit on an abstraction that other agent protocols could also plug into, or whether tying itself to ACP boxes it into coding-agent features.

## Decision

The UI's model is ACP's model, with no protocol-neutral layer beneath it. This does not restrict what can be shown. ACP's vocabulary is open and not specific to coding: sessions, content blocks, tool calls, plans, permission requests and elicitations are generic; unions are extensible; extension methods are `_`-prefixed; and `_meta` can carry anything. An agent that does something other than edit code can still be driven by the same transcript, tool call cards, plans and prompts. Unknown session updates, content blocks, config option types and tool kinds are preserved and shown generically, so a protocol feature the UI has never seen is displayed, not dropped.

## Alternatives considered

- **A protocol-neutral agent interface with ACP as one backend.** It would only pay off with a second backend, and there is none. It would also add a translation layer that has to be kept in step with ACP while hiding parts of it, which is the cost the strategy of using ACP's model directly avoids.
- **A different protocol or per-vendor APIs.** Each would need its own adapter and its own idea of sessions and history. ACP already has the agents we care about talking one protocol, with a WebSocket transport to reach them from a browser.
