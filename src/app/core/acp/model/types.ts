/**
 * The normalised model: the shapes the adapters in `core/acp/protocol/`
 * produce, and everything above them consumes. See the README in this
 * directory for how the types are meant to be read.
 */

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

type ProtocolVersion = 1 | 2;

export interface AuthMethod {
  id: string;
  /** `terminal` methods cannot run in a browser; anything else is shown as-is. */
  type: 'terminal' | 'agent' | string;
  name: string;
  description?: string | null;
  /** For `terminal` methods: the command to run on the agent's host. */
  command?: { command: string; args?: string[] } | null;
  /** The raw protocol object, preserved. */
  raw: unknown;
}

/**
 * What the connected agent supports, after normalising each version's
 * capability layout. Every UI feature that depends on an optional operation
 * reads this object; the connections section of Settings shows it as a matrix.
 */
export interface AgentCapabilities {
  protocolVersion: ProtocolVersion;
  agent: { name: string; title?: string; version?: string };
  authMethods: AuthMethod[];
  session: {
    /** Required: `false` means the connection is rejected (see `protocol/negotiate.ts`). */
    list: boolean;
    /** v2: always; v1: `session/load`. */
    resumeWithReplay: boolean;
    /** v1: `sessionCapabilities.resume`; v2: always. */
    resume: boolean;
    close: boolean;
    delete: boolean;
    fork: boolean;
    /** `session/set_title` (v2 `capabilities.session.title`, v1 `sessionCapabilities.title`). */
    title: boolean;
    additionalDirectories: boolean;
  };
  prompt: { image: boolean; audio: boolean; embeddedContext: boolean };
  mcp: { http: boolean; sse: boolean };
  /** v2: prompts during active work are inserted/held; v1: not allowed. */
  queuedPrompts: boolean;
  /** v2 background-work cancel controls (`tool_call/cancel`, `terminal/cancel`). */
  toolCancel: boolean;
}

// ---------------------------------------------------------------------------
// Content (v2-shaped, open unions)
// ---------------------------------------------------------------------------

interface TextBlock {
  type: 'text';
  text: string;
  annotations?: Record<string, unknown> | null;
  _meta?: Record<string, unknown> | null;
}
export interface ImageBlock {
  type: 'image';
  data: string;
  mimeType: string;
  uri?: string | null;
}
interface AudioBlock {
  type: 'audio';
  data: string;
  mimeType: string;
  uri?: string | null;
}
interface ResourceLinkBlock {
  type: 'resource_link';
  name: string;
  uri: string;
  title?: string | null;
  description?: string | null;
  mimeType?: string | null;
  size?: number | null;
}
interface EmbeddedResourceBlock {
  type: 'resource';
  resource: { uri: string; text?: string; blob?: string; mimeType?: string | null };
}
interface UnknownBlock {
  type: string;
  [key: string]: unknown;
}

export type ContentBlock =
  TextBlock | ImageBlock | AudioBlock | ResourceLinkBlock | EmbeddedResourceBlock | UnknownBlock;

// ---------------------------------------------------------------------------
// Diffs
// ---------------------------------------------------------------------------

type FileOperation = 'add' | 'delete' | 'modify' | 'move' | 'copy' | 'other';

/**
 * One file in a diff. What it carries depends on the version the agent spoke,
 * and the model does not hide that. v1 diffs arrive as before/after text
 * (`oldText`/`newText`) and the renderer computes hunks from them. v2 diffs
 * arrive as structured operations (path, `oldPath`, `operation`, `meta`) with
 * the textual change in the enclosing diff block's `patchText`, and the
 * renderer parses that; non-text changes have no text at all and show only
 * their operation.
 */
export interface FileChange {
  path: string;
  operation: FileOperation;
  oldPath?: string;
  /** Text before the change. Absent for new/binary files. */
  oldText?: string;
  /** Text after the change. Absent for deleted/binary files. */
  newText?: string;
  /** Structured metadata from the wire (mimeType, fileType), preserved. */
  meta?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Tool calls
// ---------------------------------------------------------------------------

type ToolKind =
  | 'read'
  | 'edit'
  | 'delete'
  | 'move'
  | 'search'
  | 'execute'
  | 'think'
  | 'fetch'
  | 'switch_mode'
  | 'other'
  | string;

type ToolCallStatus =
  'pending' | 'in_progress' | 'paused' | 'completed' | 'failed' | 'cancelled' | string;

interface ToolCallLocation {
  path: string;
  line?: number | null;
}

export interface ToolCallContent {
  type: string;
  [key: string]: unknown;
}

/**
 * An update to a tool call. Patch semantics follow v2 and apply to every
 * `*Patch` type here: omitted = unchanged, `null` = cleared/reset, value =
 * replace.
 */
export interface ToolCallPatch {
  title?: string | null;
  name?: string | null;
  kind?: ToolKind | null;
  status?: ToolCallStatus | null;
  /** Complete replacement for the content collection; `null`/`[]` clears it. */
  content?: ToolCallContent[] | null;
  locations?: ToolCallLocation[] | null;
  rawInput?: unknown;
  rawOutput?: unknown;
  cancellable?: boolean | null;
}

export interface ToolCallEntity {
  kind: 'tool';
  id: string;
  title: string | null;
  name: string | null;
  kindOf: ToolKind;
  status: ToolCallStatus;
  content: ToolCallContent[];
  locations: ToolCallLocation[];
  rawInput: unknown;
  rawOutput: unknown;
  cancellable: boolean;
  /** Client-side timing: set when the first update was observed live. */
  firstSeen: number | null;
  lastSeen: number | null;
  /** Client-side timing: set when the final status was observed live. */
  endedAt?: number | null;
  /**
   * Client-side timing: when this client stopped believing the call was still
   * running, because a turn, a replay or the socket ended without the agent
   * reporting it (`docs/decisions/unreported-ends.md`). Null while the call
   * is confirmed running; the next live update clears it. Presentation only:
   * the status stays exactly what the agent said.
   */
  unconfirmedAt?: number | null;
  /** Live observation only — omitted for replayed history. */
  live: boolean;
}

// ---------------------------------------------------------------------------
// Terminals (v2 agent-owned terminals)
// ---------------------------------------------------------------------------

export interface TerminalPatch {
  command?: string | null;
  cwd?: string | null;
  /** Authoritative replacement of accumulated output (decoded text). */
  output?: string | null;
  exitCode?: number | null;
  exitSignal?: string | null;
  exited?: boolean;
  cols?: number | null;
  rows?: number | null;
  cancellable?: boolean | null;
}

export interface TerminalEntity {
  kind: 'terminal';
  id: string;
  command: string | null;
  cwd: string | null;
  output: string;
  exitCode: number | null;
  exitSignal: string | null;
  exited: boolean;
  cols: number | null;
  rows: number | null;
  cancellable: boolean;
  /** Client-side timing, as on a tool call: observed-live stamps only. */
  firstSeen: number | null;
  /** Set when the exit was observed live; a shown duration needs both ends. */
  endedAt?: number | null;
  /** As on a tool call: when this client stopped expecting an end. */
  unconfirmedAt?: number | null;
  /** Live observation only — false for replayed history. */
  live: boolean;
}

// ---------------------------------------------------------------------------
// Messages, thoughts
// ---------------------------------------------------------------------------

export type MessageRole = 'user' | 'agent' | 'thought';

export interface MessageEntity {
  kind: 'message';
  role: MessageRole;
  id: string;
  content: ContentBlock[];
  /** True for a locally-inserted (not yet agent-acknowledged) user message. */
  local: boolean;
  /** True when queued behind a running turn on a v2 agent. */
  queued: boolean;
  deliveryUnconfirmed?: boolean;
  streaming: boolean;
}

// ---------------------------------------------------------------------------
// Compactions
// ---------------------------------------------------------------------------

export interface CompactionPatch {
  status?: string | null;
  summary?: ContentBlock[] | null;
  error?: string | null;
}

export interface CompactionEntity {
  kind: 'compaction';
  id: string;
  status: string;
  summary: ContentBlock[];
  error: string | null;
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

type PlanEntryPriority = 'high' | 'medium' | 'low' | string;
type PlanEntryStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled' | string;

interface PlanEntry {
  content: string;
  priority: PlanEntryPriority;
  status: PlanEntryStatus;
}

export interface Plan {
  /** Structured entries, or a Markdown plan when `markdown` is set. */
  entries: PlanEntry[] | null;
  markdown?: string;
  path?: string | null;
}

// ---------------------------------------------------------------------------
// Session-wide state
// ---------------------------------------------------------------------------

interface ConfigOptionValue {
  value: string;
  name: string;
  description?: string | null;
}
interface ConfigOptionGroup {
  groupId: string;
  name: string;
  options: ConfigOptionValue[];
}
export interface ConfigOption {
  configId: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: 'select' | 'boolean' | string;
  /** Current value: option value id, or boolean for `type: 'boolean'`. */
  currentValue: string | boolean | null;
  options?: ConfigOptionValue[] | ConfigOptionGroup[];
  /**
   * v1 only: this option was synthesized from `modes`/`session/set_mode`
   * (see `configOptionsFor` in `protocol/v1.ts`). Setting it routes to
   * `session/set_mode` instead of `session/set_config_option`.
   */
  viaMode?: boolean;
  /** Unknown option types are preserved in state but render no control. */
  raw?: unknown;
}

export interface AvailableCommand {
  name: string;
  description: string;
  input?: { hint?: string | null } | null;
}

export type ActivityState = 'idle' | 'running' | 'requires_action' | 'unknown';

export interface BackgroundItem {
  type: 'terminal' | 'tool_call' | 'subagent' | string;
  id: string;
  raw?: unknown;
}

export interface SessionInfo {
  title?: string | null;
  updatedAt?: string | null;
}

export interface Cost {
  amount: number;
  currency: string;
}

export interface Usage {
  used: number;
  size: number;
  cost?: Cost | null;
  /**
   * When this report reached this client (ISO), stamped by the adapters. The
   * agents that never replay usage are the reason the browser caches a
   * report at all, and the age is what keeps a cached one honest.
   */
  at?: string;
}

export interface Notice {
  severity: 'info' | 'warning' | 'error' | string;
  title: string;
  description?: string | null;
}

export interface SessionSummary {
  sessionId: string;
  cwd: string;
  title?: string | null;
  updatedAt?: string | null;
}

// ---------------------------------------------------------------------------
// Subagents (child sessions)
//
// The wire side is `protocol/subagents.ts`; what the state layer does with
// these patches is `core/state/subagent-registry.ts`.
// ---------------------------------------------------------------------------

/**
 * How a child association was learned:
 * - `announced` — an ACP `subagent_update` on the parent.
 * - `extension` — the agent's own child-session envelope
 *   (`opencode/session/child_update`), which carries the same facts.
 * - `inferred` — a delegation tool call on the parent whose recorded
 *   input/output identifies the child. An explicit report can confirm it.
 */
export type SubagentSource = 'announced' | 'extension' | 'inferred';

/**
 * A child's foreground-work snapshot. `null` means unconfirmed: no state was
 * reported, or the reported snapshot was cleared — never idle or cancelled.
 */
export interface SubagentStateSnapshot {
  state: ActivityState;
  stopReason?: string | null;
  /** A JSON-RPC error object when `stopReason` is `"error"`. */
  error?: { code?: number; message?: string } | null;
}

/**
 * One `subagent_update` patch (v1 and v2 share the shape). Every field except
 * `sessionId` follows the protocol's patch semantics: omitted = unchanged,
 * `null` = cleared, a value = wholesale replacement.
 */
export interface SubagentPatch {
  /** The child session's id (the only required field). */
  sessionId: string;
  title?: string | null;
  description?: string | null;
  /** Absolute path; while unset the child inherits its parent's. */
  cwd?: string | null;
  additionalDirectories?: string[] | null;
  /** `null` clears the set and permits nothing. */
  capabilities?: { cancel: boolean } | null;
  /** `null` unconfirms activity; a value replaces the snapshot wholesale. */
  state?: SubagentStateSnapshot | null;
  source: SubagentSource;
}

/**
 * One child association, held per connection and keyed by the child's session
 * id. A child has one parent; a later patch never re-parents it (the first
 * announcement wins, and an announcement upgrades an extension or inference).
 */
export interface SubagentAssociation {
  sessionId: string;
  parentSessionId: string;
  title: string | null;
  description: string | null;
  cwd: string | null;
  additionalDirectories: string[] | null;
  /** Only `session/cancel` is permitted, and only while this is true. */
  cancel: boolean;
  /** `null` = unconfirmed: no state reported, or the report was cleared. */
  state: SubagentStateSnapshot | null;
  source: SubagentSource;
}

// ---------------------------------------------------------------------------
// Session cursors
//
// An unstable v2 feature (the session-cursors RFD): the agent names positions
// a method can act at, such as forking. The v1 adapter does not opt in, so v1
// agents — which must not announce cursors without the opt-in — never produce
// these; only the v2 adapter translates `cursor_update`.
// ---------------------------------------------------------------------------

/**
 * Where a cursor sits: on one side of an entity the client holds. `id` is the
 * anchored entity's protocol id — a `messageId`, `toolCallId` or
 * `compactionId`, per `type`.
 */
export interface CursorAnchor {
  type:
    | 'user_message'
    | 'agent_message'
    | 'agent_thought'
    | 'session_message'
    | 'tool_call'
    | 'compaction'
    | string;
  position: 'before' | 'after' | string;
  id: string;
}

/**
 * Which methods accept a cursor. Each capability is a presence flag, as on
 * tool calls; the RFD says clients ignore capabilities they don't recognize,
 * so only `fork` is modelled.
 */
interface CursorCapabilities {
  fork: boolean;
}

/**
 * One cursor: a position in the session where a method can act. Announced by
 * the agent, upserted by `cursorId`, and never moved — a later position is a
 * new cursor.
 */
export interface SessionCursor {
  id: string;
  /**
   * The first anchor received; null until one arrives. A cursor with no
   * anchor, or one anchored to an entity this client does not hold, cannot
   * be placed and no action is offered for it.
   */
  anchor: CursorAnchor | null;
  capabilities: CursorCapabilities;
}

/** One `cursor_update` patch, with the same semantics as every other patch. */
export interface CursorPatch {
  /** Present only when the wire carried `capabilities`: an object replaces, `null` clears. */
  capabilities?: CursorCapabilities | null;
  /** Present only when the wire carried a readable anchor; the first one received wins. */
  anchor?: CursorAnchor | null;
}

// ---------------------------------------------------------------------------
// Session events
// ---------------------------------------------------------------------------

/**
 * The single event vocabulary, shaped like v2's `session/update`: upserts
 * keyed by entity type and id, with the patch semantics described on
 * {@link ToolCallPatch}. Adapters emit these; the reducers in `core/state` are
 * the only consumers.
 *
 * - `message` carries either the whole `content` (v2 `agent_message` and the
 *   like: replace) or an `append` chunk. The id is the entity's identity.
 * - `activity` is the session's foreground state. v2 reports it; v1 has to be
 *   synthesised (see `protocol/v1.ts`).
 * - `notice` is live-only: the session model discards it during replay.
 * - `replayComplete` ends the replay of history that began with an open;
 *   events before it are history, events after it are live.
 * - `sessionMessage` and `unknown` carry the raw update and are shown
 *   generically. `unknown` is anything the adapter did not recognise.
 * - `cursor` is an upsert of one session cursor (see the cursors section):
 *   position metadata the model keeps, not a timeline entity.
 *
 * Requests from the agent (permission, elicitation) are not events: see
 * {@link PendingRequest}.
 */
export type SessionEvent =
  | {
      t: 'message';
      role: MessageRole;
      id: string;
      content?: ContentBlock[];
      append?: ContentBlock[];
    }
  | { t: 'tool'; id: string; patch: ToolCallPatch }
  | { t: 'toolContentChunk'; id: string; content: ToolCallContent }
  | { t: 'terminal'; id: string; patch: TerminalPatch }
  | { t: 'terminalOutput'; id: string; text: string }
  | { t: 'plan'; id: string; plan: Plan }
  | { t: 'planRemoved'; id: string }
  | { t: 'activity'; state: ActivityState; stopReason?: string; background?: BackgroundItem[] }
  | { t: 'config'; options: ConfigOption[] }
  | { t: 'commands'; commands: AvailableCommand[] }
  | { t: 'info'; title?: string | null; updatedAt?: string | null }
  | { t: 'usage'; used: number; size: number; cost?: Cost | null; at?: string }
  | { t: 'notice'; notice: Notice }
  | { t: 'compaction'; id: string; patch: CompactionPatch }
  | { t: 'compactionSummary'; id: string; content: ContentBlock }
  | { t: 'subagent'; parentSessionId: string; patch: SubagentPatch }
  | { t: 'sessionMessage'; raw: unknown }
  | { t: 'cursor'; id: string; patch: CursorPatch }
  | { t: 'replayComplete' }
  | { t: 'unknown'; raw: unknown };

/** Every session event, tagged with the session it belongs to. */
export interface TaggedSessionEvent {
  sessionId: string;
  event: SessionEvent;
}

// ---------------------------------------------------------------------------
// Requests from the agent (permission, elicitation)
//
// Delivered as `PendingRequest` objects with a `respond` callback, outside the
// event stream: the agent is waiting on an answer.
// ---------------------------------------------------------------------------

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | string;
}

export type PermissionOutcome =
  { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };

export interface PermissionRequest {
  kind: 'permission';
  requestId: string | number;
  sessionId: string;
  title: string;
  description?: string | null;
  options: PermissionOption[];
  /** Structured subject when the agent provided one; `toolCall` for v1. */
  subject?: { type: string; [key: string]: unknown } | null;
  /** The tool call this request is attached to, when known (positions the card). */
  toolCallId?: string | null;
  respond: (outcome: PermissionOutcome) => void;
}

export interface ElicitationField {
  name: string;
  title?: string | null;
  description?: string | null;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | string;
  required: boolean;
  enumValues?: string[];
  enumOptions?: { const: string; title: string; description?: string | null }[];
  multiSelect?: {
    values?: string[];
    options?: { const: string; title: string; description?: string | null }[];
  };
  minimum?: number | null;
  maximum?: number | null;
  minLength?: number | null;
  maxLength?: number | null;
  pattern?: string | null;
  format?: string | null;
  default?: unknown;
}

export interface ElicitationRequest {
  kind: 'elicitation';
  requestId: string | number;
  sessionId: string;
  mode: 'form' | 'url' | string;
  message: string;
  elicitationId?: string | null;
  url?: string | null;
  fields?: ElicitationField[];
  requiredFields?: string[];
  respond: (
    action:
      | { action: 'accept'; content: Record<string, unknown> }
      | { action: 'decline' }
      | { action: 'cancel' },
  ) => void;
}

export type PendingRequest = PermissionRequest | ElicitationRequest;

/** One answered field of a request: the question next to the answer given. */
export interface AnswerLine {
  question: string;
  answer: string;
}

/**
 * The record a request this tab answered leaves in the timeline, keyed
 * `answer:<request id>` where the request stood. The client's own state, not
 * protocol state — an agent never replays an answer — so it dies with the
 * model it lives in (`docs/decisions/answered-requests.md`).
 */
export interface AnswerEntity {
  kind: 'answer';
  id: string;
  /** The headline the request was asked under: the elicitation message. */
  title: string;
  /** Each answered question next to its chosen answer, in form order. */
  lines: AnswerLine[];
}

// ---------------------------------------------------------------------------
// Entity keys — `type:id`, stable across replays
// ---------------------------------------------------------------------------

export type Entity =
  | MessageEntity
  | ToolCallEntity
  | TerminalEntity
  | CompactionEntity
  | SubagentEntity
  | AnswerEntity
  | UnknownEntity;

/** The tool statuses that end a call; any other status is still going. */
const endedToolStatuses: readonly string[] = ['completed', 'failed', 'cancelled'];

/**
 * True while the agent has not reported the entity's end: a tool call in a
 * non-final status, a terminal that has not exited. Everything the UI does
 * with "still running" starts here — the spinner and ticking elapsed, the
 * work strip, and the `unconfirmedAt` marking of a client that has stopped
 * believing it (`docs/decisions/unreported-ends.md`).
 */
export function isRunningEntity(entity: Entity): entity is ToolCallEntity | TerminalEntity {
  if (entity.kind === 'tool') return !endedToolStatuses.includes(entity.status);
  return entity.kind === 'terminal' && !entity.exited;
}

interface UnknownEntity {
  kind: 'unknown';
  id: string;
  raw: unknown;
}

/** A subagent card in the parent's timeline: the association as announced. */
export interface SubagentEntity {
  kind: 'subagent';
  /** The child session's id — the timeline key `subagent:<id>`. */
  id: string;
  parentSessionId: string;
  title: string | null;
  description: string | null;
  /** The child's working directory; `null` while unset (it inherits its parent's). */
  cwd: string | null;
  /** `null` = unconfirmed. */
  state: SubagentStateSnapshot | null;
}
