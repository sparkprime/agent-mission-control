# src/app/core

Everything that is not a screen: the ACP protocol layer, the application's state, and what persists across reloads. Nothing here renders anything, and nothing here knows about routes.

```
acp/          talks to agents: transport, JSON-RPC, version adapters; delivers a normalised model
state/        holds what the UI shows: connections, the session list, the open session
persistence/  the browser-side state that survives a reload
```

Data flows one way. `acp/` turns wire messages into normalised events, `state/` folds those events into signals that screens read, and `persistence/` stores the small amount of client state that cannot be re-asked of the agent. `state/` imports `acp/` and `persistence/`; they import neither it nor each other.
