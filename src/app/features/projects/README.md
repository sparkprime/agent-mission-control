# projects

The connection's "New session in…" dialog starts a session in a directory the user chooses. The session joins the matching project in the rail, or a new project appears for that directory.

The dialog cannot check that the directory exists, so validation is only that the path looks absolute (POSIX, drive-letter or UNC). If the agent rejects `session/new` for the path, its error is shown in the dialog and nothing is created. Suggestions show known paths on the current connection first, followed by paths from other connections.
