# src/app/features

One directory per screen or area of the UI. Each reads state from `core/state`, calls back into it to act, and renders with the pieces in `ui/`. A feature never touches the wire: it sees the normalised model and the stores, not protocol messages.

Features do not import each other's components. What two of them need to share goes into `core/state` (if it is state) or `ui/` (if it is presentation). `shell` is the exception by role: it is the frame that hosts every routed screen and the rail.
