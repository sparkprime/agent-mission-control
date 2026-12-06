# shell

The frame around every screen: the rail on the left and a main pane holding exactly one routed screen. `app.ts` renders it once and it is never torn down, so the rail keeps its scroll position and live state while the routed screen changes.

`title.ts` owns `document.title` for the tab's lifetime: a leaf-first title ("session title — Mission Control"), recomputed from the route and session state, with the hidden-tab attention flags of `features/session/attention.ts` prefixed on top. The shell instantiates the service; nothing else writes the title.

Screens are laid out inside the main pane and must not assume they own the viewport. The one cross-file contract is `--head-inset`: when the rail is hidden, the shell floats a "Show sessions" button and a Settings link over the pane's top-left corner and sets this custom property on the pane. A screen that has its own header bar (`features/session`, `features/browse`) uses it as the header's left padding so its title clears the buttons.

The brand row at the top of the rail holds the Settings link (the shell's only entry to it), beside the rail's hide toggle.
