# shell

The frame around every screen: the rail on the left and a main pane holding exactly one routed screen. `app.ts` renders it once and it is never torn down, so the rail keeps its scroll position and live state while the routed screen changes.

`title.ts` owns `document.title` for the tab's lifetime: a leaf-first title ("session title — Mission Control"), recomputed from the route and session state, with the hidden-tab attention flags of `features/session/attention.ts` prefixed on top. The shell instantiates the service; nothing else writes the title.

Screens are laid out inside the main pane. On wide screens, hiding the rail floats a "Show sessions" button and a Settings link over the pane's top-left corner. `--head-inset` keeps the session and browse headers clear of those buttons.

At 900px and below, the top bar shows the Mission Control brand alongside Sessions and Settings. Sessions opens a full-screen modal panel with its own heading and a back arrow that returns to the underlying screen. The panel also closes on navigation or Escape. Its open state is independent of the wide-screen sidebar preference. The shell follows the visual viewport at normal zoom so the on-screen keyboard leaves space for the composer; height-limited controls can use `--visible-height` with a viewport-unit fallback.
