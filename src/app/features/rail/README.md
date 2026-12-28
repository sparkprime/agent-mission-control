# rail

The left-hand tree of every connection, its projects and their sessions. It owns no data: the projects and nested subagent children come from `ConnectionRuntime.projects()` (see `core/state/project-index.ts`), the folder rows from `core/state/project-folders.ts`, and the browse pane in `features/browse` is built from the same index, so the two cannot disagree. `Rail` renders connections; `RailProject` renders one project node.

## The tree

The folder tree is the one layout (`docs/decisions/one-rail-layout.md`): a connection's projects group by working-directory prefixes, folder siblings sort by name, and a chain of group-only folders fits on one row. A directory that has its own sessions keeps the project row and its actions; the projects and folders nested under it are always visible beside it, and its chevron expands only its sessions. Each displayed folder level adds eight pixels of indentation.

Every row follows one rule: the chevron expands what is beneath the row, the name navigates to that node's browse page (`features/browse`), and the rest of the row is a pointer-only toggle. The row of the node the route addresses — the directory being browsed, or the directory of the open session — carries the highlight, along with the connection row of the route's connection.

Expansion uses tab-local keys for project paths, group-only paths among them: a compact row toggles every path it represents. Navigating to a project or session reveals its ancestor folders once, including when the connection's listing hasn't arrived yet.

## Rows

- **Connection**: a leading glyph, name, and the agent's name and version once known. Clicking the row toggles expansion. Expanding is what opens a connection's socket (unless auto-connect already did), so on a connection that isn't connected the same click also connects or retries. A disabled connection still expands, to a row offering Enable; it never opens a socket.
- **Folder**: chevron, folder icon and label. The row toggles the chain it stands for; the label navigates to the directory's browse page.
- **Project**: folder icon, label (full path as tooltip), a "+" to start a session, and a menu. Nested folders and projects appear above the project's own sessions.
- **Session**: title and relative time, highlighted when it is the one open in this tab. Subagent children nest under their parent row, indented, marked with a bot glyph and one step quieter. They are never root rows. The group is collapsed until expanded with the parent row's chevron, so a session that delegates a lot does not flood the rail; the chevron's tooltip says how many children are hidden.
- **Show all**: the end of an expanded project's preview. An expanded project shows its ten most recent root rows, and this row reveals the rest — the count it states is exact when the listing holds every session, and merely "Show all sessions" when the project still pages on the agent. The session open in this tab never falls out of the preview: its row, or the parent row of the subagent open in it, is appended to the ten when the preview would cut it, so the reveal on opening a session lands on a visible row.
- **More**: pages in a project's older sessions, offered only in the full view — the preview's "Show all" is the way to reach it. The connection's own refresh loads its whole listing, so only a project whose `cwd`-filtered pages outlast it needs one.

Settings sits in the rail pane's footer (the shell's chrome, on the drawer's header on a narrow screen), so the tree takes the rail's full height.

The connection name and the project label name no session, so they link to the browse pane and never create anything; see `features/browse`. The project "+" starts a session in that project's directory via `/c/:id/d/:cwd/new` (`features/session`). The connection's "New session in…" opens the directory picker (`features/projects`).

Session rows are real `<a href>` links, so middle-click, ctrl/cmd-click and "open in new tab" work natively. This is how "several sessions at once" is done; the rail adds no handling for it. The row menu's "Open in new tab" opens the row's own link, built with the same location strategy as `routerLink`, and the session header's menu opens the same URL for the session it heads.

The row menu's Delete removes the session on the agent (`SessionStore.deletedOnAgent` clears what the browser kept for it). When the tab is viewing that session, the view goes to the project it ran in; a delete issued from anywhere else moves no view.

## Status glyph

The glyph at the head of a connection row is also its status and expansion indicator. Shape carries the state and colour only reinforces it, so the rail is readable without colour: a chevron means connected (and shows expansion), a spinner means connecting, a key means authentication is required, and a slashed plug means not connected. An ✕ is never used, because it reads as a close button. Colour adds the flavour: red for failed, amber for authentication, dimmed for disabled. The row's tooltip and accessible label say what the glyph means and what a click does.

## Live indicators

Only the session open in this tab shows a spinner (running) or an amber dot (a permission or elicitation is waiting). ACP cannot ask what a session is doing without opening it, so a session running in another tab shows nothing here.

The exception is a subagent child. Its indicators come from the state its association reports, which is the only way a child's activity is known without opening it. A collapsed group folds that onto the parent row: it takes the spinner when any hidden child is running and the dot when any needs input, so collapsed activity stays visible.

## Expansion

Expansion flags are persisted per connection, per project and per parent session, so the tree reopens as it was left. Opening a session, or landing on the browse pane, expands the connection and project on the path to it — and the subagent group of an open child under its parent — once, so the rail shows where you arrived. That reveal pins nothing: collapsing any row afterwards sticks, even the ones that own the open session, until another session is opened or a fresh deep link arrives.

A project's full view — every loaded row, not the preview of ten — is the one expansion state that never persists. It lives in the runtime's memory (`ConnectionRuntime.fullyShownProjects`) and ends when the project collapses or the tab reloads, so a full view asked for once cannot flood the rail on every later load (`docs/decisions/rail-project-preview.md`).
