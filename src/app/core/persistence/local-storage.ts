/**
 * The browser-wide state: one JSON document under a single `localStorage`
 * key, shared by every tab of this origin.
 *
 * - connections: id, name, URL, enabled flag and order, the backend type
 *   (standard or ticket), and the ticket authentication: the type
 *   (none, HTTP Basic, shared key, or token endpoint), the typed secrets —
 *   the Basic password, the shared Bearer key — in this shared document
 *   only behind the *remember* consent of its section
 *   (docs/decisions/key-storage.md), in this tab's sessionStorage otherwise
 *   (session-keys.ts) — the names of the ticket exchange (endpoint, answer
 *   path, subprotocol prefix), and the token endpoint's URL, reading fields
 *   and request headers, none of which is a secret. The token the endpoint mints is a secret and
 *   is never stored: it lives in the tab's memory
 *   (core/acp/transport/token-endpoint.ts).
 * - display preferences;
 * - the subagent cache (`PersistedSubagent`) and the usage cache
 *   (`PersistedUsage`) — the two exceptions to "the agent re-provides
 *   everything": facts some agents only ever report live, never in a replay,
 *   so a reload that cannot ask for them keeps the last one seen here;
 * - the recent-models list (`PersistedModelPick`) — the model-category
 *   options the user last picked per connection. Not a cache of reported
 *   facts: the model a new session should start on is the one thing no agent
 *   can re-provide, because no session exists yet to ask, so the browser
 *   remembers the picks (`docs/decisions/recent-models.md`);
 * - the unsent draft text (`PersistedDoc.drafts`), per connection and
 *   session — the composer's words the agent never received: ACP has no home
 *   for input until it is sent, so a draft is the browser's to keep
 *   (`docs/decisions/persisted-drafts.md`). The image attachments queued
 *   with a draft are not stored: base64 images would eat the quota, so they
 *   stay in the tab's memory (`core/state/drafts.ts`).
 *
 * Deliberately not stored: session ids, titles, transcripts, a session's
 * config option values, and anything else the agent can re-provide. The
 * recent-models list and the draft texts are the carve-outs: choices and
 * unsent words, not reported state. The one route-related hint, a session's
 * `cwd`, lives in the URL only. A tab's own
 * view of the app (rail expansion and size, per-block expansion) lives in the
 * tab document (`tab-store.ts`), not here.
 *
 * Multi-tab: every change is a `mutate`, a function applied to freshly-read
 * storage in one synchronous read → apply → write, so a tab never writes from
 * a stale copy of the document — it merges into whatever the other tabs
 * committed — and two tabs cannot tear the write, because each `mutate` runs
 * as one uninterruptible task. A `storage` listener re-reads the document when
 * another tab writes it, so a tab that only reads follows along. The one
 * conflict a user can hit is editing a connection that another tab removed
 * since it was read: `updateConnection` reports it, and the connections
 * dialog says so instead of closing.
 *
 * Known limits of the contract:
 *
 * - Connection URLs, including any token in them, are stored in plain text.
 *   XSS in this app would expose them, which is part of why agent output is
 *   treated as untrusted.
 * - `localStorage` is per browser and per origin (scheme, host and port), so
 *   another port or host starts with no connections. There is no export or
 *   import.
 *
 * Versioning: the document carries a `version`, and `load` runs the
 * `migrations` from the stored version up to the current one, then
 * `normalizeDoc` repairs the shape. Normalising drops malformed connection
 * entries, fills in missing preferences with defaults, and is what keeps a
 * hand-edited or older document loadable. A document that cannot be parsed is
 * discarded and replaced by a fresh one. A version newer than this code is
 * read as is and rewritten at the current version. Write failures (storage
 * full or unavailable) are ignored: the tab keeps working in memory.
 */
import { computed, Injectable, signal, type Signal } from '@angular/core';
import type { Cost } from '../acp/model/types';
import { DEFAULT_TICKET_EXCHANGE } from '../acp/transport/ticket-transport';

/**
 * What stands behind the connection URL: a plain ACP WebSocket endpoint
 * (websocketd and friends), or a server that can require a credential and
 * exchanges it for a one-time ticket the socket presents as a subprotocol
 * (`core/acp/transport/ticket-transport.ts`). Tickets are not standard ACP,
 * so the type is explicit in the dialog rather than guessed.
 */
export type BackendType = 'standard' | 'ticket';

/**
 * How a connection proves itself to the ticket endpoint. The
 * standard backend authenticates by URL only, so its connections carry
 * `none`. `basic` is a typed pair; `shared-key` is one key typed whole,
 * presented as the Bearer credential — the static token where
 * `token-endpoint` (`docs/decisions/token-endpoint-auth.md`) mints one
 * from a URL the browser signs in to.
 */
export type AuthType = 'none' | 'basic' | 'shared-key' | 'token-endpoint';

export interface PersistedConnection {
  id: string;
  name: string;
  url: string;
  /** Optional filesystem alias overriding the URL's hostname for rail host grouping; '' uses the default. */
  hostAlias: string;
  enabled: boolean;
  order: number;
  backend: BackendType;
  /** Which of the ticket credentials this connection presents. */
  auth: AuthType;
  /** HTTP Basic username for the ticket request; '' when none. */
  username: string;
  /**
   * The typed secret — the Basic password, or the shared key presented as
   * Bearer — when the *remember* consent of its section put it here. One
   * typed without the consent lives in this tab's `sessionStorage` only
   * (`session-keys.ts`); either way `ConnectionService.effectiveAuth`
   * is where the two stores meet.
   */
  key: string;
  /** The ticket endpoint: a path appended to the connection URL's, a whole `http(s)` URL, or empty for its own path. */
  ticketEndpoint: string;
  /** The JSON path of the ticket in the endpoint's answer. */
  ticketJsonPath: string;
  /** What the ticket is appended to, to make the subprotocol offered; empty offers the bare ticket. */
  ticketSubprotocol: string;
  /** The URL whose answer carries the token (`auth: 'token-endpoint'`); not a secret. */
  tokenUrl: string;
  /** The JSON path of the minted token in the endpoint's answer; '' is OAuth's `access_token`. */
  tokenPath: string;
  /** The JSON path of the token's lifetime in seconds; '' is OAuth's `expires_in`. */
  expiresInPath: string;
  /**
   * Request headers the mint sends, one Name: value pair per line
   * (`auth: 'token-endpoint'`); '' sends none. Not a secret.
   */
  tokenHeaders: string;
  /** Minutes to hold a token that states no lifetime anywhere; 0 holds it for 60 (the transport's default). */
  fallbackMinutes: number;
}

export interface DisplayPreferences {
  theme: 'system' | 'light' | 'dark';
  density: 'comfortable' | 'compact';
  collapseThinking: boolean;
  collapseToolCalls: boolean;
  /** Desktop only: `true` makes Enter send; `false` lets it insert a newline. */
  enterToSend: boolean;
  /**
   * What to do with a never-prompted, empty session this tab created, on
   * leave. Anything else — a draft holder included — is never a candidate.
   * Ask by default: the delete is silent otherwise, and a wrong guess costs
   * real history.
   */
  deleteEmptySessions: 'always' | 'ask' | 'never';
  /** Browser notifications for hidden-tab attention (off until enabled). */
  notifications: boolean;
  /** Diff rendering preference: 'unified' | 'split'. */
  diffView: 'unified' | 'split';
  /** Connect to every enabled connection when the app loads. */
  autoConnect: boolean;
}

/**
 * A cached subagent association, per connection. Only what the agent itself
 * reported, and only identity and display fields (see `SubagentRegistry` for
 * why the rest is not cached). The cache exists because opencode reports child
 * sessions live but never replays the relationship, so a reload that opens
 * the child directly, with no parent replay, would otherwise lose the nesting.
 * Opening the parent re-derives the tree and refreshes the cache.
 */
export interface PersistedSubagent {
  sessionId: string;
  parentSessionId: string;
  title: string | null;
  description: string | null;
  cwd: string | null;
  additionalDirectories: string[] | null;
  /** How the association was learned: `announced` | `extension` | `inferred`. */
  source: string;
}

/**
 * A cached usage report, per connection and session. Agents exist that send
 * `usage_update` live but never replay it, so a session reopened here would
 * otherwise show no context usage until its next turn ends here. The cache is
 * the last report that reached this browser — `at` is when — and the agent
 * overwrites it in the model on every report it does send. See
 * `ConnectionService.persistUsage` for the write path and
 * `SessionStore.openWithCwd` for the read.
 */
export interface PersistedUsage {
  used: number;
  size: number;
  cost: Cost | null;
  /** When the report reached this client, ISO. */
  at: string;
}

/**
 * One remembered model pick: the value id the user set on the option with
 * this `configId`. Per connection the picks are kept newest first,
 * deduplicated and capped. The agent re-provides every open session's
 * current values; what it cannot provide is the model a session that does
 * not exist yet should start on, so the browser remembers the choices. New
 * sessions start on the newest still-offered pick
 * (`SessionStore.applyRememberedModels`), and the config bar heads its
 * model picker with the rest (`config-bar.ts`). See
 * `docs/decisions/recent-models.md`.
 */
export interface PersistedModelPick {
  configId: string;
  value: string;
}

export interface PersistedDoc {
  version: number;
  connections: PersistedConnection[];
  prefs: DisplayPreferences;
  /** Per connection id: the cached subagent associations. */
  subagents: Record<string, PersistedSubagent[]>;
  /** Per connection id, per session id: the cached usage report. */
  usage: Record<string, Record<string, PersistedUsage>>;
  /** Per connection id: the remembered model picks, newest first, capped. */
  recentModels: Record<string, PersistedModelPick[]>;
  /**
   * Per connection id, per session id: the composer's unsent draft text. An
   * absent entry is an empty draft. Written as the user types
   * (`core/state/drafts.ts`); cleared when the message is sent or the
   * session is gone.
   */
  drafts: Record<string, Record<string, string>>;
}

const STORAGE_KEY = 'agent-mission-control:v1';
const CURRENT_VERSION = 13;

function defaultPreferences(): DisplayPreferences {
  return {
    theme: 'system',
    density: 'comfortable',
    collapseThinking: true,
    collapseToolCalls: true,
    enterToSend: true,
    deleteEmptySessions: 'ask',
    notifications: false,
    diffView: 'unified',
    autoConnect: true,
  };
}

/** Migrations keyed by the version they upgrade from. A missing one just bumps the version. */
const migrations: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>> = {
  // v0 → v1: the doc gains its version field. `version` must come after the
  // spread, or the old value survives and `load` migrates forever.
  0: (doc) => ({ ...doc, version: 1 }),
  // v1 → v2: rail expansion leaves the shared document for the tab document
  // (`tab-store.ts`). `normalizeDoc` drops the field.
  1: (doc) => ({ ...doc, version: 2 }),
  // v2 → v3: the document gains the usage cache. `normalizeDoc` fills it in.
  2: (doc) => ({ ...doc, version: 3 }),
  // v3 → v4: `collapseToolGroups` becomes `collapseToolCalls` — the row it
  // steers is the individual tool call, not a group. The value carries over.
  3: (doc) => {
    const { collapseToolGroups, ...prefs } = (doc.prefs ?? {}) as Record<string, unknown>;
    return {
      ...doc,
      version: 4,
      prefs: { ...prefs, collapseToolCalls: collapseToolGroups ?? true },
    };
  },
  // v4 → v5: the document gains the recent-models list. `normalizeDoc` fills
  // it in.
  4: (doc) => ({ ...doc, version: 5 }),
  // v5 → v6: connections gain the ticket backend fields.
  // `normalizeDoc` fills them in.
  5: (doc) => ({ ...doc, version: 6 }),
  // v6 → v7: the document gains the unsent draft texts. `normalizeDoc`
  // fills them in.
  6: (doc) => ({ ...doc, version: 7 }),
  // v7 → v8: connections gain the ticket authentication type and the
  // token endpoint's fields. `normalizeDoc` fills them in (a stored key
  // reads as `basic`, everything else as `none`).
  7: (doc) => ({ ...doc, version: 8 }),
  // v8 → v9: the `acp-demux` backend type is named for what it does, `ticket`,
  // and the ticket exchange's names become connection fields (`normalizeDoc`
  // fills them in with the names a v8 connection already spoke).
  8: (doc) => ({
    ...doc,
    version: 9,
    connections: Array.isArray(doc.connections)
      ? (doc.connections as Record<string, unknown>[]).map((c) =>
          c?.backend === 'acp-demux' ? { ...c, backend: 'ticket' } : c,
        )
      : doc.connections,
  }),
  // v9 → v10: the ticket exchange's names are stored as they stand, so an
  // empty one is empty. A v9 document wrote an empty name for "the default",
  // so each becomes the default's value here.
  9: (doc) => ({
    ...doc,
    version: 10,
    connections: Array.isArray(doc.connections)
      ? (doc.connections as Record<string, unknown>[]).map((c) =>
          c && typeof c === 'object'
            ? {
                ...c,
                ticketEndpoint: c.ticketEndpoint || DEFAULT_TICKET_EXCHANGE.ticketEndpoint,
                ticketJsonPath: c.ticketJsonPath || DEFAULT_TICKET_EXCHANGE.ticketJsonPath,
                ticketSubprotocol: c.ticketSubprotocol || DEFAULT_TICKET_EXCHANGE.ticketSubprotocol,
              }
            : c,
        )
      : doc.connections,
  }),
  // v10 → v11: connections gain the token endpoint's request headers.
  // `normalizeDoc` fills them in.
  10: (doc) => ({ ...doc, version: 11 }),
  // v11 → v12: the rail's project layout becomes the folder tree, the one
  // layout; the preference is gone.
  11: (doc) => {
    const prefs = { ...((doc.prefs as Record<string, unknown>) ?? {}) };
    delete prefs.projectLayout;
    return { ...doc, version: 12, prefs };
  },
  // v12 → v13: connections gain an optional host alias override.
  // `normalizeDoc` fills it in with '' (default from URL hostname).
  12: (doc) => ({ ...doc, version: 13 }),
};

/** What a `mutate` returns from its function when the change cannot apply. */
export const conflict = Symbol('conflict');

@Injectable({ providedIn: 'root' })
export class PersistenceStore {
  private readonly docInternal = signal<PersistedDoc>(this.load());

  /** The whole document, for the one consumer that reconciles per-connection state. */
  readonly doc: Signal<PersistedDoc> = this.docInternal;

  readonly connections = computed(() => this.docInternal().connections);
  readonly prefs = computed(() => this.docInternal().prefs);
  /** Cached subagent associations, per connection id. */
  readonly subagents = computed(() => this.docInternal().subagents);
  /** Cached usage reports, per connection id. */
  readonly usage = computed(() => this.docInternal().usage);
  /** Remembered model picks, per connection id. */
  readonly recentModels = computed(() => this.docInternal().recentModels);
  /** Unsent draft texts, per connection id. */
  readonly drafts = computed(() => this.docInternal().drafts);

  private readonly listeners = new Set<(doc: PersistedDoc) => void>();

  constructor() {
    if (typeof window === 'undefined') return;
    // Another tab wrote the document: follow it. This tab's own writes need
    // no event — `mutate` has already read the result back into the signal.
    window.addEventListener('storage', (event) => {
      if (event.key !== STORAGE_KEY) return;
      const doc = this.load();
      this.docInternal.set(doc);
      this.emit(doc);
    });
  }

  /**
   * Called after every change to the document — this tab's or another tab's —
   * with the new document. For state a signal cannot carry: the runtimes in
   * `ConnectionService` are sockets, not derivations.
   */
  onChange(listener: (doc: PersistedDoc) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  updatePrefs(patch: Partial<DisplayPreferences>): void {
    this.mutate((doc) => ({ ...doc, prefs: { ...doc.prefs, ...patch } }));
  }

  /**
   * Apply one change to the document. The function receives freshly-read
   * storage — so it merges into whatever the other tabs committed since this
   * tab last looked — and returns the next document, the same document to
   * write nothing, or `conflict` when the change cannot apply (then nothing
   * is written and nothing is emitted).
   */
  mutate(
    op: (doc: PersistedDoc) => PersistedDoc | typeof conflict,
  ): PersistedDoc | typeof conflict {
    const base = this.load();
    const next = op(base);
    if (next === conflict) return conflict;
    if (next !== base) this.save(next);
    this.docInternal.set(next);
    this.emit(next);
    return next;
  }

  private emit(doc: PersistedDoc): void {
    for (const listener of [...this.listeners]) listener(doc);
  }

  private load(): PersistedDoc {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return freshDoc();
      let doc = JSON.parse(raw) as Record<string, unknown>;
      let version = typeof doc.version === 'number' ? doc.version : 0;
      while (version < CURRENT_VERSION) {
        const migrate = migrations[version];
        doc = migrate ? migrate(doc) : { ...doc, version: version + 1 };
        version = typeof doc.version === 'number' ? doc.version : version + 1;
      }
      return normalizeDoc(doc);
    } catch {
      return freshDoc();
    }
  }

  private save(doc: PersistedDoc): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(doc));
    } catch {
      // Storage full or unavailable: the app still works for this tab.
    }
  }
}

function freshDoc(): PersistedDoc {
  return {
    version: CURRENT_VERSION,
    connections: [],
    prefs: defaultPreferences(),
    subagents: {},
    usage: {},
    recentModels: {},
    drafts: {},
  };
}

function normalizeSubagents(raw: unknown): Record<string, PersistedSubagent[]> {
  const out: Record<string, PersistedSubagent[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [connectionId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const entries = list
      .map((entry): PersistedSubagent | null => {
        const o = entry as Record<string, unknown>;
        if (typeof o?.sessionId !== 'string' || typeof o?.parentSessionId !== 'string') return null;
        return {
          sessionId: o.sessionId,
          parentSessionId: o.parentSessionId,
          title: typeof o.title === 'string' ? o.title : null,
          description: typeof o.description === 'string' ? o.description : null,
          cwd: typeof o.cwd === 'string' ? o.cwd : null,
          additionalDirectories: Array.isArray(o.additionalDirectories)
            ? o.additionalDirectories.filter((d): d is string => typeof d === 'string')
            : null,
          source: typeof o.source === 'string' ? o.source : 'extension',
        } satisfies PersistedSubagent;
      })
      .filter((entry): entry is PersistedSubagent => entry !== null);
    if (entries.length > 0) out[connectionId] = entries;
  }
  return out;
}

function normalizeUsage(raw: unknown): Record<string, Record<string, PersistedUsage>> {
  const out: Record<string, Record<string, PersistedUsage>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [connectionId, sessions] of Object.entries(raw as Record<string, unknown>)) {
    if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) continue;
    const entries: Record<string, PersistedUsage> = {};
    for (const [sessionId, value] of Object.entries(sessions as Record<string, unknown>)) {
      const o = value as Record<string, unknown>;
      if (typeof o?.used !== 'number' || typeof o?.size !== 'number' || typeof o?.at !== 'string') {
        continue;
      }
      const cost = o.cost as Record<string, unknown> | null | undefined;
      entries[sessionId] = {
        used: o.used,
        size: o.size,
        cost:
          cost && typeof cost === 'object' && typeof cost.amount === 'number'
            ? {
                amount: cost.amount,
                currency: typeof cost.currency === 'string' ? cost.currency : '',
              }
            : null,
        at: o.at,
      } satisfies PersistedUsage;
    }
    if (Object.keys(entries).length > 0) out[connectionId] = entries;
  }
  return out;
}

/**
 * The auth type of a stored connection: the stored field when it is one,
 * else what a document before the field had — a key means `basic`, no key
 * means `none`.
 */
function normalizeAuth(o: Record<string, unknown>): AuthType {
  if (o.auth === 'basic' || o.auth === 'shared-key' || o.auth === 'token-endpoint') return o.auth;
  return typeof o.key === 'string' && o.key ? 'basic' : 'none';
}

function normalizeDoc(raw: Record<string, unknown>): PersistedDoc {
  const fallback = freshDoc();
  const connections = Array.isArray(raw.connections)
    ? (raw.connections as unknown[])
        .map((c) => {
          const o = c as Record<string, unknown>;
          if (typeof o?.id !== 'string' || typeof o?.url !== 'string') return null;
          return {
            id: o.id,
            name: typeof o.name === 'string' ? o.name : o.url,
            url: o.url,
            hostAlias: typeof o.hostAlias === 'string' ? o.hostAlias.trim() : '',
            enabled: o.enabled !== false,
            order: typeof o.order === 'number' ? o.order : 0,
            backend: o.backend === 'ticket' ? 'ticket' : 'standard',
            auth: normalizeAuth(o),
            username: typeof o.username === 'string' ? o.username : '',
            key: typeof o.key === 'string' ? o.key : '',
            ticketEndpoint:
              typeof o.ticketEndpoint === 'string'
                ? o.ticketEndpoint
                : DEFAULT_TICKET_EXCHANGE.ticketEndpoint,
            ticketJsonPath:
              typeof o.ticketJsonPath === 'string'
                ? o.ticketJsonPath
                : DEFAULT_TICKET_EXCHANGE.ticketJsonPath,
            ticketSubprotocol:
              typeof o.ticketSubprotocol === 'string'
                ? o.ticketSubprotocol
                : DEFAULT_TICKET_EXCHANGE.ticketSubprotocol,
            tokenUrl: typeof o.tokenUrl === 'string' ? o.tokenUrl : '',
            tokenPath: typeof o.tokenPath === 'string' ? o.tokenPath : '',
            expiresInPath: typeof o.expiresInPath === 'string' ? o.expiresInPath : '',
            tokenHeaders: typeof o.tokenHeaders === 'string' ? o.tokenHeaders : '',
            fallbackMinutes:
              typeof o.fallbackMinutes === 'number' && o.fallbackMinutes > 0
                ? o.fallbackMinutes
                : 0,
          } satisfies PersistedConnection;
        })
        .filter((c): c is PersistedConnection => c !== null)
        .sort((a, b) => a.order - b.order)
    : [];
  return {
    version: CURRENT_VERSION,
    connections,
    prefs: { ...fallback.prefs, ...((raw.prefs as Partial<DisplayPreferences>) ?? {}) },
    subagents: normalizeSubagents(raw.subagents),
    usage: normalizeUsage(raw.usage),
    recentModels: normalizeRecentModels(raw.recentModels),
    drafts: normalizeDrafts(raw.drafts),
  };
}

function normalizeRecentModels(raw: unknown): Record<string, PersistedModelPick[]> {
  const out: Record<string, PersistedModelPick[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [connectionId, picks] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(picks)) continue;
    const entries = picks
      .map((pick): PersistedModelPick | null => {
        const o = pick as Record<string, unknown>;
        if (typeof o?.configId !== 'string' || typeof o?.value !== 'string') return null;
        return { configId: o.configId, value: o.value } satisfies PersistedModelPick;
      })
      .filter((pick): pick is PersistedModelPick => pick !== null);
    if (entries.length > 0) out[connectionId] = entries;
  }
  return out;
}

function normalizeDrafts(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [connectionId, sessions] of Object.entries(raw as Record<string, unknown>)) {
    if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) continue;
    const entries: Record<string, string> = {};
    for (const [sessionId, text] of Object.entries(sessions as Record<string, unknown>)) {
      // An empty text is no draft; storing it would only grow the document.
      if (typeof text === 'string' && text.length > 0) entries[sessionId] = text;
    }
    if (Object.keys(entries).length > 0) out[connectionId] = entries;
  }
  return out;
}

export function newConnectionId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
