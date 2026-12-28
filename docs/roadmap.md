# Roadmap

Things the app is meant to grow into and does not do yet. This is intent, not documentation of the code; the README and the code are the source of truth for what exists.

- **Rewinding a session.** `session/rewind` is cursor-driven like forking, but needs a client capability declaration in `initialize` and a destructive verb this UI has no design for yet. Forking and its cursor actions are built (`docs/decisions/fork-at-cursors.md`).
- **A background-work panel.** v2 reports background items with a turn's activity, and `tool_call/cancel` and `terminal/cancel` exist on the wire. Cancelling a single tool call is built, and the work strip (`src/app/features/session/work-strip/`) already derives running work from the timeline and counts the reported items the timeline never showed. What is not built is a panel that acts on the reported list itself: following a subagent into its own session view, per-item controls, terminal writing.
- **A richer view of session-directed messages.** Messages from another session render generically ("message from another session").
- **Protocol-driven login.** Authentication methods an agent advertises are shown, but the UI cannot run them. A method that needs a terminal can only be run on the agent's host.
- **Browser credentials on the ticket exchange.** The token endpoint mints from a browser-signed-in request; the smaller sibling — `credentials: 'include'` straight at the ticket exchange, the server doing Negotiate itself — is not built.
- **Interactive sign-in.** The token endpoint works only where the browser can sign in without interaction. An OAuth flow that needs a redirect or a popup (no ambient credential) would be its own feature.
- **An authentication plugin.** A deployer-supplied module for minters the declarative token-endpoint config cannot read; needs a loader, a versioned contract and a deployment story.
- **Other attachments.** Images are supported. Embedded resources (needs the `embeddedContext` capability) and audio (needs `audio`) are not. The composer's attachments are a list of content blocks, so these slot in without a redesign.
- **A per-connection protocol-version override.** Only needed if a real harness mishandles version negotiation.
- **Installable as a PWA.**
- **A session finder.** A search over every connection's listed sessions — recent first, matched by title, naming the connection and project — so a session is found without knowing which project holds it. The rail's per-project preview keeps the tree scannable; a finder reaches beyond the tree.
