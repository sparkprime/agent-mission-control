# One state for a reconnect cycle

## Context

A socket drops and the runtime retries on a backoff; an outage can last
minutes, and every attempt in it fails. Per-attempt statuses — spinner while
an attempt runs, error glyph and error pane when it fails — make the outage a
flashing rail row: each flip says only "it failed", which the user can act on
no differently from "it is retrying", and the cycle retries either way.

## Decision

The retries are one cycle with one status. `reconnecting` holds from the
drop — or a pressed Reconnect, which starts a fresh cycle rather than a
single attempt — until the cycle ends: a connect succeeds (`ready`), the
retries run out (`error`, with its Reconnect button), or a failure a
retry cannot fix ends the cycle at once — the agent demands
authentication (`auth-required`), or the ticket exchange is refused
(`error`, with the reason: a wrong key or a refused origin). Both are
fixed only by the user — the credentials, the key, the origin — so a new
attempt presents the same ones to the same server. A failed attempt inside
the cycle leaves its reason in `errorText` — the row tooltip and the browse
banner carry it ahead of "— reconnecting…" — and schedules the next attempt
from the failure path itself, so the cycle survives the callers of
`ensureReady` that swallow failures (a rail click, a focus refresh).
Attempts outside a cycle — the first connect, one a config change triggers —
report failure terminally: nothing is retrying, so the error state with its
button is the truth.

The backoff itself is the usual one: 1 s doubling to a 30 s cap, jittered,
eight attempts (`ConnectionRuntime`).

## Alternatives considered

- **Debounce the display, keep per-attempt statuses.** What every consumer
  needs to know is "a cycle is running", which is exactly what the status
  carries; hiding the churn per component re-derives it in each of them.
- **Stop retrying at the first failure.** An unreachable server is the
  transient case the cycle exists for; the alternative makes the user press
  Reconnect by hand up to eight times per outage.
- **Retry authentication failures inside the cycle too.** A demand for
  credentials only the user can supply is not met by waiting; the cycle
  ends and the rail points at Settings. A refused ticket exchange is the
  same shape: the server has seen this key and this origin and turned them
  down, and no attempt of the cycle's changes either.
