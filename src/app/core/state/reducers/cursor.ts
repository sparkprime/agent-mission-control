/**
 * Cursor upserts: the session's cursor map, and where an anchor places a
 * cursor in the timeline. The wire side (the session-cursors RFD, v2 only)
 * is `core/acp/protocol`; this is what the events mean for the model.
 */
import type { CursorAnchor, CursorPatch, SessionCursor } from '../../acp/model/types';

/** What a cursor without capabilities — or a cleared patch — reads as. */
const noCapabilities = (): { fork: boolean } => ({ fork: false });

/**
 * Applies one `cursor` event to the map: an upsert keyed by the cursor's id.
 * The first anchor received wins and is never replaced (the RFD fixes it);
 * `capabilities` follows the patch semantics — omitted keeps the stored
 * value, `null` clears it, an object replaces it whole. A first-seen cursor
 * starts with no capabilities, which the same update then patches.
 */
export function reduceCursor(
  cursors: ReadonlyMap<string, SessionCursor>,
  id: string,
  patch: CursorPatch,
): Map<string, SessionCursor> {
  const existing = cursors.get(id);
  const cursor: SessionCursor = existing
    ? { ...existing, capabilities: { ...existing.capabilities } }
    : { id, anchor: null, capabilities: noCapabilities() };
  if (patch.anchor != null && cursor.anchor == null) cursor.anchor = patch.anchor;
  if (patch.capabilities !== undefined) {
    cursor.capabilities = patch.capabilities ?? noCapabilities();
  }
  const next = new Map(cursors);
  next.set(id, cursor);
  return next;
}

/**
 * The timeline key of the entity an anchor names, or null when this client
 * cannot place the cursor: an unknown anchor type or position, or
 * `session_message`, whose generic entity carries no stable key. An
 * unplaceable cursor is kept but no action is offered for it — the RFD
 * forbids guessing a position.
 */
export function anchorEntityKey(anchor: CursorAnchor): string | null {
  if (anchor.position !== 'before' && anchor.position !== 'after') return null;
  switch (anchor.type) {
    case 'user_message':
      return `message:user:${anchor.id}`;
    case 'agent_message':
      return `message:agent:${anchor.id}`;
    case 'agent_thought':
      return `message:thought:${anchor.id}`;
    case 'tool_call':
      return `tool:${anchor.id}`;
    case 'compaction':
      return `compaction:${anchor.id}`;
    default:
      return null;
  }
}
