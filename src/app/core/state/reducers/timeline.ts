/**
 * Entity keys: which timeline entity an event addresses. A key is `type:id`.
 */
import type { SessionEvent } from '../../acp/model/types';

/**
 * The entity key an event addresses, or null for non-entity events. Message
 * keys carry the role, so a user and an agent message may share an id. Each
 * call for a `notice` mints a new key (its position is fixed at receipt), so
 * call it once per event.
 */
export function keyForEvent(event: SessionEvent): string | null {
  switch (event.t) {
    case 'message':
      return `message:${event.role}:${event.id}`;
    case 'tool':
      return `tool:${event.id}`;
    case 'toolContentChunk':
      // May arrive before the creating update; the reducer then creates the
      // entity, so the timeline must too.
      return `tool:${event.id}`;
    case 'terminal':
      return `terminal:${event.id}`;
    case 'terminalOutput':
      return `terminal:${event.id}`;
    case 'compaction':
      return `compaction:${event.id}`;
    case 'compactionSummary':
      return `compaction:${event.id}`;
    case 'subagent': {
      // The card for a child in its parent's transcript, keyed by the child.
      const id = event.patch.sessionId || `raw-${stableStringify(event.patch)}`;
      return `subagent:${id}`;
    }
    case 'sessionMessage': {
      // Pass-through entities: keyed by message or session id when present,
      // otherwise by a stable digest of the raw payload.
      const raw = event.raw as Record<string, unknown> | undefined;
      const id =
        typeof raw?.messageId === 'string'
          ? raw.messageId
          : typeof raw?.sessionId === 'string'
            ? `sub-${raw.sessionId}`
            : `raw-${stableStringify(raw)}`;
      return `${event.t}:${id}`;
    }
    case 'unknown':
      return `unknown:${stableStringify(event.raw)}`;
    case 'notice':
      return `notice:${noticeSeq()}`;
    default:
      return null;
  }
}

let noticeCounter = 0;
function noticeSeq(): string {
  noticeCounter += 1;
  return String(noticeCounter);
}

function stableStringify(value: unknown): string {
  try {
    return JSON.stringify(sortKeys(value)) ?? 'null';
  } catch {
    return 'circular';
  }
}

function sortKeys(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(sortKeys);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = sortKeys((value as Record<string, unknown>)[key]);
  }
  return out;
}
