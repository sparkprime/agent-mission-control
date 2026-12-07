/**
 * Tool calls: a `tool` event patches the entity and a `toolContentChunk`
 * appends to its content. `live` marks events observed as they happen rather
 * than replayed, because only those carry timings (`firstSeen`, `lastSeen`,
 * `endedAt`): history has no durations. A live event also clears
 * `unconfirmedAt` — it is the agent speaking about the call again, so a
 * belief that its end was never reported is over
 * (`docs/decisions/unreported-ends.md`).
 */
import type { SessionEvent, ToolCallEntity, ToolCallPatch } from '../../acp/model/types';

export function reduceTool(
  tool: ToolCallEntity | undefined,
  event: SessionEvent,
  live = false,
): ToolCallEntity | undefined {
  if (event.t === 'tool') {
    return applyToolPatch(tool, event.id, event.patch, live);
  }
  if (event.t === 'toolContentChunk') {
    // A chunk before any full update creates the call with this chunk.
    const base = tool ?? applyToolPatch(undefined, event.id, {}, live);
    const next: ToolCallEntity = { ...base, content: [...base.content, event.content] };
    if (live) {
      const now = Date.now();
      next.lastSeen = now;
      next.unconfirmedAt = null;
    }
    return next;
  }
  return tool;
}

function applyToolPatch(
  tool: ToolCallEntity | undefined,
  id: string,
  patch: ToolCallPatch,
  live: boolean,
): ToolCallEntity {
  const now = Date.now();
  const base: ToolCallEntity = tool ?? {
    kind: 'tool',
    id,
    title: null,
    name: null,
    kindOf: 'other',
    status: 'pending',
    content: [],
    locations: [],
    rawInput: null,
    rawOutput: null,
    cancellable: false,
    firstSeen: live ? now : null,
    lastSeen: live ? now : null,
    live,
  };
  const next: ToolCallEntity = { ...base };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.name !== undefined) next.name = patch.name;
  if (patch.kind !== undefined) next.kindOf = patch.kind ?? 'other';
  if (patch.status !== undefined) next.status = patch.status ?? 'pending';
  if (patch.content !== undefined) next.content = patch.content ?? [];
  if (patch.locations !== undefined) next.locations = patch.locations ?? [];
  if (patch.rawInput !== undefined) next.rawInput = patch.rawInput;
  if (patch.rawOutput !== undefined) next.rawOutput = patch.rawOutput;
  if (patch.cancellable !== undefined && patch.cancellable !== null)
    next.cancellable = patch.cancellable;
  if (live) {
    next.lastSeen = now;
    next.unconfirmedAt = null;
  }
  // Duration needs both ends observed live.
  if (
    live &&
    isTerminalStatus(next.status) &&
    !isTerminalStatus(base.status) &&
    base.firstSeen !== null
  ) {
    next.endedAt = now;
  }
  return next;
}

function isTerminalStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}
