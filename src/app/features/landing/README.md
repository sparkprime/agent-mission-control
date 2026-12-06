# landing

The screen at `/`. With no connections it is the first-run onboarding: what the app needs (an ACP agent reachable over `ws://` or `wss://`), how to add one, and the security note that an ACP server can run commands on its host. How such an endpoint comes to exist is deliberately left to the agent side; the connection dialog in `features/connections` carries local recipes (standard backend).

With at least one connection it is an empty main pane beside the rail, plus a short "Recent" list. That list only draws on sessions the connections have already loaded, so it is empty until they have listed, and it cannot reach further back than the first pages.
