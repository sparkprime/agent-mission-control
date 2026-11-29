/**
 * The wire side of subagents, shared by both adapters: turning `subagent_update`
 * and opencode's child-session envelope into the model's `SubagentPatch`, and
 * the generic reference scan the registry uses to infer children. What the
 * state layer concludes from those patches is `core/state/subagent-registry.ts`.
 *
 * An agent can expose a child in two ways, and the client invites both. A
 * spec-conformant agent announces it with `subagent_update` on the parent's
 * stream (the v1 handshake advertises the `subagents` capability for this).
 * opencode instead wraps child traffic in its own `opencode/session/child_update`
 * notification, which it sends only to clients that opt in through the
 * `opencode/child-session-updates` flag in the client's `_meta`. Only the v1
 * handshake in `negotiate.ts` sends either; the v2 adapter handles the envelope
 * if it arrives but does not ask for it.
 */
import type { SubagentPatch, SubagentSource, SubagentStateSnapshot } from '../model/types';
import type { ActivityState } from '../model/types';
import { asArray, asObject, asString, type W } from './wire-helpers';

/** opencode's child-session envelope, opted into via client `_meta`. */
export const CHILD_UPDATE_METHOD = 'opencode/session/child_update';

/** The client `_meta` flag that opts into {@link CHILD_UPDATE_METHOD}. */
export const CHILD_UPDATES_META = 'opencode/child-session-updates';

/** Normalize a `state` snapshot (`SubagentUpdate.state`, same shape as a `state_update`). */
function normalizeSubagentState(raw: unknown): SubagentStateSnapshot | null {
  const o = asObject(raw);
  if (!o) return null;
  const state = asString(o.state);
  if (!state) return null;
  const snapshot: SubagentStateSnapshot = { state: state as ActivityState };
  if ('stopReason' in o) snapshot.stopReason = asString(o.stopReason);
  const error = asObject(o.error);
  if (error) {
    snapshot.error = {
      code: typeof error.code === 'number' ? error.code : undefined,
      message: asString(error.message) ?? '',
    };
  }
  return snapshot;
}

/**
 * Normalizes a `subagent_update` payload to patch semantics: a field is in the
 * patch only if it was on the wire, so omitted stays "unchanged" and an explicit
 * `null` stays "cleared". Returns `null` without a usable `sessionId`: an
 * announcement that names no child announces nothing.
 */
export function normalizeSubagentUpdate(raw: W, source: SubagentSource): SubagentPatch | null {
  const sessionId = asString(raw.sessionId);
  if (!sessionId) return null;
  const patch: SubagentPatch = { sessionId, source };
  if ('title' in raw) patch.title = asString(raw.title);
  if ('description' in raw) patch.description = asString(raw.description);
  if ('cwd' in raw) patch.cwd = asString(raw.cwd);
  if ('additionalDirectories' in raw) {
    patch.additionalDirectories = asArray(raw.additionalDirectories).filter(
      (d): d is string => typeof d === 'string',
    );
  }
  if ('capabilities' in raw) {
    const caps = asObject(raw.capabilities);
    patch.capabilities = caps ? { cancel: caps.cancel != null } : null;
  }
  if ('state' in raw) patch.state = normalizeSubagentState(raw.state);
  return patch;
}

/**
 * The envelope's free-form `status` string → a state snapshot. The mapping is
 * ours: the envelope reports a lifecycle word, not an ACP `state_update`.
 * `null` for an unrecognized status: the child keeps its last snapshot.
 */
function stateFromExtensionStatus(status: string): SubagentStateSnapshot | null {
  switch (status) {
    case 'created':
    case 'running':
      return { state: 'running' };
    case 'completed':
    case 'done':
    case 'idle':
      return { state: 'idle', stopReason: 'end_turn' };
    case 'error':
      return { state: 'idle', stopReason: 'error' };
    default:
      return null;
  }
}

/** One child-notification extracted from the vendor envelope. */
export type ChildEnvelopeEvent =
  | {
      kind: 'status';
      parentSessionId: string;
      childSessionId: string;
      title: string | null;
      state: SubagentStateSnapshot | null;
    }
  | {
      /** An ordinary session update for the child — it names the parent too. */
      kind: 'update';
      parentSessionId: string;
      childSessionId: string;
      title: string | null;
      update: W;
    };

/**
 * Parses an `opencode/session/child_update` notification: a `status` carries
 * the association's facts (parent, title, lifecycle state), and an `update`
 * wraps an ordinary session update for the child. Every frame names the parent,
 * which the child's own `session/list` entry and replay do not. The parent is `parentSessionId`, else `rootSessionId`; frames
 * naming neither, or no child, are dropped.
 */
export function parseChildEnvelope(params: unknown): ChildEnvelopeEvent | null {
  const p = asObject(params);
  if (!p) return null;
  const childSessionId = asString(p.childSessionId) ?? asString(p.sessionId);
  if (!childSessionId) return null;
  const parentSessionId = asString(p.parentSessionId) ?? asString(p.rootSessionId) ?? '';
  if (!parentSessionId) return null;
  const title = asString(p.title);
  if (p.type === 'update') {
    const update = asObject(p.update);
    if (!update) return null;
    return { kind: 'update', parentSessionId, childSessionId, title, update };
  }
  if (p.type === 'status') {
    const status = asString(p.status);
    if (!status) return null;
    return {
      kind: 'status',
      parentSessionId,
      childSessionId,
      title,
      // An unrecognized status reads as `null`: the child keeps its snapshot.
      state: stateFromExtensionStatus(status),
    };
  }
  return null;
}

/** Keys whose string values are read as child-session references by {@link sessionRefsIn}. */
const REF_KEYS = /^(sessionID|sessionId|childSessionId)$/;

/** Depth bound for {@link sessionRefsIn}: tool input/output is shallow. */
const REF_MAX_DEPTH = 4;

/**
 * Session ids referenced by a tool call's recorded input/output — values under
 * the child-pointing id keys (`sessionID`, `sessionId`, `childSessionId`),
 * searched recursively but shallowly. Values that merely mention an id in
 * prose do not count (only the named keys are read).
 *
 * Ancestor-pointing keys (`rootSessionId`, `parentSessionId`) are
 * deliberately **not** scanned: naming an ancestor in an output must not
 * create a child edge pointing back at it.
 */
export function sessionRefsIn(value: unknown, depth = 0): string[] {
  if (depth > REF_MAX_DEPTH) return [];
  if (typeof value !== 'object' || value === null) return [];
  const refs: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) refs.push(...sessionRefsIn(item, depth + 1));
    return refs;
  }
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (REF_KEYS.test(key) && typeof v === 'string' && v) refs.push(v);
    else refs.push(...sessionRefsIn(v, depth + 1));
  }
  return refs;
}
