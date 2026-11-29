# browse

The pane for a rail click that names no session (a connection name, a project label). Such a click must not create one: a session is created only by an explicit New session action, never as a side effect of navigating. The pane names the kind of node (Connection or Project) in a heading, shows what it knows about it and points back at the rail, which is where the node's children (projects, sessions) and the actions on them live. It lists none of them itself, so nothing is shown twice.

- `/c/:connectionId` is connection mode: the agent's name and version and the connection's address.
- `/c/:connectionId/d/:cwd` is project mode: the project's path, percent-encoded in the segment.

Deep-linking to a path the agent lists nothing for is not an error: the rail has no project there to offer a New session, so the pane shows a hint and the New session button itself, because starting a session is the only way a project comes to exist.

The header trail is the same in both modes (connection, then project folder) and carries no agent version: that is connection metadata, shown in the body. The pane mirrors the connection's status when it isn't ready (disabled, connecting, failed, authentication required) as a banner with the matching action, since in those states there is nothing to list. A connection id with no config shows a "not found" pane.

Landing here expands the rail path to the project, like a deep link to a session does, so the project's sessions are visible in the rail.
