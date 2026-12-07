/**
 * The clock the UI's live elapsed displays read: one signal, written once a
 * second, shared by every reader. A running tool call or terminal ticks a
 * client-measured elapsed (ACP carries no timestamps: see
 * `docs/decisions/observed-timing.md`), so each ticking display derives from
 * this one signal instead of keeping its own timer — one interval however
 * many rows are running, and none when nothing reads it.
 *
 * Readers call `liveNow()` inside a `computed`, which makes the computed
 * re-evaluate each second; anywhere else it is a plain `Date.now()`. The
 * interval starts at the first read and never stops: it costs one signal
 * write per second, and zoneless change detection renders only what the new
 * value actually changed.
 */
import { signal } from '@angular/core';

const now = signal(Date.now());
let ticking = false;

/** Now, per the shared second tick. */
export function liveNow(): number {
  if (!ticking) {
    ticking = true;
    setInterval(() => now.set(Date.now()), 1_000);
  }
  return now();
}
