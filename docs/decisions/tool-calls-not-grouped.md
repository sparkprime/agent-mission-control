# Tool calls are not grouped

## Context

Agents make runs of consecutive tool calls: a read, an edit, a test, one after another. Two ways to present a run are on offer. Render each call as its own row, the way a lone call has always rendered: icon, name, title, summary, status, always visible. Or summarise the run under one collapsible header — "3 tool calls · read ×2 · edit" — that opens to the rows it stands for.

A summary row compresses a long run, which matters for an agent that fires a dozen parallel reads. But it costs more than it saves when the run is short, and a UI where the same thing renders two ways depending on how many of it are adjacent reads as two different things. The header also hides what each call was unless the reader opens it: in replayed history, which is most of what a reopened session shows, a whole turn's work can sit behind a row that names only counts and kinds. And a summary row has no stable entity of its own to anchor on, so scroll position restores past a run rather than into it.

## Decision

Every tool call renders as its own row, always. There is no summary header, no grouping, no run detection in the transcript; the segments are the timeline. A run of calls reads as one block of consecutive rows, kept tight by the transcript's spacing, and each row is independently expandable, remembered per tab like thoughts (`tab-store.ts`), and anchored by its own entity key so a restored reading position can land inside a run. The toolbar's expand-all and collapse-all set every call.

Compression is not lost where it matters most: while a turn runs, the reader is at the bottom and sees calls arrive one at a time, where each row is one line of information rather than one of N hidden behind a count. It is only replayed history that shows the whole run at once, and there the rows are the information.

## Alternatives considered

- **Group the run behind a summary header.** Compresses long runs, but the single call and the run render differently, a collapsed header names counts instead of what happened, and `data-key` anchoring skips the run.
- **Restyle the summary header to match a tool row.** Removes the visual difference but keeps the two behaviours: a count in place of the call's own title, and expansion state on the run instead of the call.
- **Group every run, even one.** One look everywhere, but a lone call — the common case — loses its row's information behind a "1 tool call" header and costs an extra click.
- **Show the first few rows, group the rest.** Consistent for short runs and compressed for long ones, at the price of a threshold, a third visual, and the same rows rendering differently the moment the run grows past it.
