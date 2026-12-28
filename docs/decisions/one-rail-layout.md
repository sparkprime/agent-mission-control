# The rail is one folder tree

## Context

The rail's job is to make every session on every connection findable in one glance, and a connection's projects are directories on the agent's host. Two layouts served that: a flat list of projects ordered by recent activity, and a folder tree grouping them by their path prefixes. Each connection-wide setting meant two code paths in the rail, two mental models between machines, and a setting to explain before the rail makes sense.

The flat list's real advantage was recency: the project you touched last sat on top. That advantage belongs to a page, not a tree — the browse page of a connection lists its directories newest first, and the landing page leads with recent sessions — so the tree can carry structure alone.

## Decision

The rail is always the folder tree. A directory's projects nest under the folders of their paths, sibling folders sort by name, and a run of folders with no projects of their own compacts into one row. Two same-named directories on one connection need no synthetic label: their place in the tree is the disambiguation.

Every row follows one rule: the chevron expands what is beneath the row, the name navigates to that node's browse page, and the rest of the row is a pointer-only toggle. A project's nested projects and folders are always visible; only its sessions wait behind its chevron, because the directory structure is what the tree is for, and a project with hundreds of sessions should not hide its children behind a session-preview toggle.

## Alternatives considered

- **A flat, by-recency list.** Sessions and projects arrive newest first, which serves the common return-to-recent case — but rows lose the path that tells two same-named directories apart, and the recency ordering is exactly what the connection page and the landing page already provide.
- **Keeping both behind a preference.** Two layouts is two rail implementations to test and explain, and a preference that changes the shape of the primary navigation costs more than either layout gains.
