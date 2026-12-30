# landing

The screen at `/`. With no connections it is the first-run onboarding: what the app needs (an ACP agent reachable over `ws://` or `wss://`), how to add one, and the security note that an ACP server can run commands on its host. How such an endpoint comes to exist is deliberately left to the agent side; the connection dialog in `features/connections` carries local recipes (standard backend).

With at least one connection, Home shows sessions that need input or are running, then recent sessions and one-click starts in recently used host directories (one entry per host alias and directory, opening a connection chooser when the host has several enabled connections). The lists draw on sessions the connections have already loaded.
