# projects

Adding a project. ACP has no project concept and no directory listing, so a project exists only because a session exists in a directory. "Add project" therefore works by starting a session in the path the user types, and the project appears in the rail because it now has a session.

The dialog cannot check that the directory exists, so validation is only that the path looks absolute (POSIX, drive-letter or UNC). If the agent rejects `session/new` for the path, its error is shown in the dialog and nothing is created. Suggestions offer paths already seen on any connection, so a path used on one agent is a click away on another.
