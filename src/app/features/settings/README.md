# settings

The editor for the display and behaviour preferences held by `PersistenceStore` (`core/persistence`), and the home of the Connections section (`features/connections`), which manages the connection configs. The page only writes the preferences; each is read where it takes effect:

- Theme and density are applied to the `<html>` element: by `app.ts` at load and by this page on change. Theme is the OS setting unless overridden. All colour and spacing come from CSS custom properties, so a theme is just a different set of values.
- Default collapse behaviour, diff view and send key are read by the session screen (`features/session`).
- Project layout is read by the rail (`features/rail`).
- Empty-session deletion is read by `SessionStore` when the user leaves a session this tab created that never received a prompt. It only applies where the agent advertises `session/delete`, and it asks before deleting by default.
- Auto-connect is read by `ConnectionService` at start-up.
- Browser notifications are read by `features/session/attention.ts`, which raises them for a hidden tab. Turning the preference on asks the browser for permission, which can be refused; the preference stays on but nothing is shown.
