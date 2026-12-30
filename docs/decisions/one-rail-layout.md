# The rail is one folder tree

## Context

The rail's job is to make every session on every connection findable in one glance, and a connection's projects are directories on the agent's host. Two layouts served that: a flat list of projects ordered by recent activity, and a folder tree grouping them by their path prefixes. Each connection-wide setting meant two code paths in the rail, two mental models between machines, and a setting to explain before the rail makes sense.

The flat list's real advantage was recency: the project you touched last sat on top. Home lists recent sessions and projects across connections, leaving the tree ordered by directory structure.

## Decision

The rail is always the folder tree. A directory's projects nest under the folders of their paths, sibling folders sort by name, and a run of folders with no projects of their own compacts into one row. Two same-named directories on one connection need no synthetic label: their place in the tree is the disambiguation.

A connection or directory row is one expand/collapse control, including its label and chevron. A directory with sessions of its own expands its nested folders and projects along with its sessions. Selecting a session opens it; on a phone, that is when the drawer closes.

## Alternatives considered

- **Connection and directory pages.** Filtered listings duplicate what the rail shows, while making the label behave differently from the chevron. Keeping expansion in place also lets phone users drill down without leaving the drawer.
- **Nested projects always visible beside a project's row.** Two chevrons that hide different things — a folder's its whole subtree, a project's only its sessions — read as the same control doing different work on different rows. Reaching a nested project costs one chevron press, the same press that reaches anything else in the tree.
- **A flat, by-recency list.** Sessions and projects arrive newest first, which serves the common return-to-recent case — but rows lose the path that tells two same-named directories apart, and the recency ordering is exactly what Home already provides.
- **Keeping both behind a preference.** Two layouts is two rail implementations to test and explain, and a preference that changes the shape of the primary navigation costs more than either layout gains.
