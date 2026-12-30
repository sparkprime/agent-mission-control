# rail

The left-hand tree of every host, its merged directories and their sessions. It owns no data: per-connection projects and nested subagent children come from `ConnectionRuntime.projects()` (see `core/state/project-index.ts`), host grouping and directory folding from `ConnectionService.hosts()` (see `core/state/host-groups.ts`), and the folder rows from `core/state/project-folders.ts`. `Rail` renders hosts; `RailProject` renders one merged directory node.

## The tree

The folder tree is the one layout (`docs/decisions/one-rail-layout.md`): connections are grouped by effective host alias (the connection's optional alias override, else the hostname of its WebSocket URL). A host's directories merge by normalized working directory so sessions from different agents appear side by side, group by working-directory prefixes, sort folder siblings by name, and collapse a chain of group-only folders onto one row. A directory that has its own sessions keeps the project row and its actions, and its chevron carries everything beneath the row — nested projects and folders along with its sessions — as every folder's chevron carries its children. Each displayed folder level adds eight pixels of indentation.

The glyph and label of each host, folder or project act as a single expand/collapse button. The host and directory addressed by the session route carry the highlight.

Expansion uses tab-local keys for hosts and host-scoped project paths, group-only paths among them: a compact row toggles every path it represents. Navigating to a session reveals its host and ancestor folders once, including when the listing hasn't arrived yet; editing an open session's host alias reveals the new host and folder once.

## Rows

- **Host**: a leading status glyph, the effective host alias, and either the connection name and agent info (single connection) or the connection count (multiple connections). Clicking the row toggles expansion. Expanding starts and refreshes every enabled connection on that host (unless auto-connect already did). A failed, auth-required or disabled connection renders its own status pane directly beneath the host row, prefixed with its connection name when the host has several, so an unavailable agent leaves its siblings usable.
- **Folder**: chevron, folder icon and label. The row toggles the chain it stands for.
- **Project**: folder icon, label (full path as tooltip), a "+" to start a session, and a menu. Nested folders and projects appear above the project's own sessions, and only while it is expanded.
- **Session**: title and relative time, highlighted when it is the one open in this tab. Subagent children nest under their parent row, indented, marked with a bot glyph and one step quieter. They are never root rows. The group is collapsed until expanded with the parent row's chevron, so a session that delegates a lot does not flood the rail; the chevron's tooltip says how many children are hidden.
- **Show all**: the end of an expanded project's preview. An expanded project shows its ten most recent root rows, and this row reveals the rest — the count it states is exact when the rail knows it holds every row the agent lists (the connection's refresh ran to the listing's end, and the project's own first page brought nothing unlisted), and merely "Show all sessions" when rows it has never listed could sit beyond that page (another client's newer work, or a refresh cut off at its page cap). The preview is an affordance only while it hides rows: a project whose ten rows hold everything loaded offers no reveal. The session open in this tab never falls out of the preview: its row, or the parent row of the subagent open in it, is appended to the ten when the preview would cut it, so the reveal on opening a session lands on a visible row.
- **More**: pages in a project's older sessions, offered only in the full view. The preview's "Show all" is the way to reach it, except where there is no preview to reach through — a project that already shows every loaded row offers the pager directly. Paging is itself what enters the full view, so the rows a page appends never sink behind a preview. The pager is offered only where it could reach rows the rail has never listed: the connection's refresh follows the whole listing to its end, so a fully listed project offers none — there is nothing more to fetch.

Settings sits in the rail pane's footer (the shell's chrome, on the drawer's header on a narrow screen), so the tree takes the rail's full height.

The project "+" starts a session in that directory directly via `/c/:id/d/:cwd/new` when the host has one enabled connection, or opens a chooser listing every enabled connection on that host when it has several. The host's "New session in…" opens the directory picker (`features/projects`), which limits directory suggestions to that host and offers a connection selector when several are enabled.

Session rows are real `<a href>` links, so middle-click, ctrl/cmd-click and "open in new tab" work natively. This is how "several sessions at once" is done; the rail adds no handling for it. The row menu's "Open in new tab" opens the row's own link, built with the same location strategy as `routerLink`, and the session header's menu opens the same URL for the session it heads.

The row menu's Delete removes the session on the agent (`SessionStore.deletedOnAgent` clears what the browser kept for it). When the tab is viewing that session, the view goes Home; a delete issued from anywhere else moves no view.

## Status glyph

The glyph at the head of a connection row is also its status and expansion indicator. Shape carries the state and colour only reinforces it, so the rail is readable without colour: a chevron means connected (and shows expansion), a spinner means connecting, a key means authentication is required, and a slashed plug means not connected. An ✕ is never used, because it reads as a close button. Colour adds the flavour: red for failed, amber for authentication, dimmed for disabled. The row's tooltip and accessible label say what the glyph means and what a click does.

## Live indicators

Only the session open in this tab shows a spinner (running) or an amber dot (a permission or elicitation is waiting). ACP cannot ask what a session is doing without opening it, so a session running in another tab shows nothing here.

The exception is a subagent child. Its indicators come from the state its association reports, which is the only way a child's activity is known without opening it. A collapsed group folds that onto the parent row: it takes the spinner when any hidden child is running and the dot when any needs input, so collapsed activity stays visible.

## Expansion

Expansion flags are persisted per host, per host directory and per parent session, so the tree reopens as it was left. Opening a session expands the host and directory on the path to it — and the subagent group of an open child under its parent — once, so the rail shows where you arrived. That reveal pins nothing: collapsing any row afterwards sticks, even the ones that own the open session, until another session is opened or a fresh deep link arrives.

A directory's full view — every loaded row across the host, not the preview of ten — is the one expansion state that never persists. It lives in `ConnectionService.fullyShownHostProjects` and ends when the directory collapses or the tab reloads, so a full view asked for once cannot flood the rail on every later load (`docs/decisions/rail-project-preview.md`). Paging older sessions remains connection-specific: each contributing connection with more pages offers its own More button.
