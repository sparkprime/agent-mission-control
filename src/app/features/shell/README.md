# shell

The frame around every screen: the rail on the left and a main pane holding exactly one routed screen. `app.ts` renders it once and it is never torn down, so the rail keeps its scroll position and live state while the routed screen changes.

`title.ts` owns `document.title` for the tab's lifetime: a leaf-first title ("session title — Mission Control"), recomputed from the route and session state, with the hidden-tab attention flags of `features/session/attention.ts` prefixed on top. The shell instantiates the service; nothing else writes the title.

Screens are laid out inside the main pane. On wide screens the rail toggle sits in the pane's top-left corner whether the rail is shown or hidden — one click, same place, both directions — and `--head-inset` keeps the session and browse headers clear of it (and of the Settings link that joins it while the rail is hidden; shown, Settings lives in the rail's footer). The brand in the rail's header is the home link.

At 900px and below, the top bar shows the Mission Control brand on the home route and a home arrow anywhere else, alongside Sessions and Settings. Sessions opens a full-screen modal panel with its own heading and a back arrow that returns to the underlying screen; its button carries a mark while some session on some connection needs input. The panel also closes on navigation or Escape. Its open state is independent of the wide-screen sidebar preference. The panel also closes on navigation or Escape. Its open state is independent of the wide-screen sidebar preference. The shell follows the visual viewport at normal zoom so the on-screen keyboard leaves space for the composer; height-limited controls can use `--visible-height` with a viewport-unit fallback.
