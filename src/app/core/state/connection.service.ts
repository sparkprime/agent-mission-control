/**
 * The set of connections: `ConnectionService` owns one `ConnectionRuntime`
 * (`connection-runtime.ts`) per configured connection, kept in line with the
 * shared document (`local-storage.ts`) — its own writes and another tab's. It
 * is the only writer of persisted connections and the shared caches (the
 * subagent associations, the usage reports, the recent-model picks and the
 * unsent draft texts), so
 * the rest of the app changes
 * those only through it, and the rail's per-tab expansion reaches the tab
 * document (`tab-store.ts`) through it.
 */
import { computed, inject, Injectable, signal, type Signal } from '@angular/core';
import { buildHostGroups, effectiveHostAlias, hostProjectKey, type HostGroup } from './host-groups';
import { normalizeCwd } from './project-index';
import { ConnectionRuntime, type ConnectionHost } from './connection-runtime';
import {
  PersistenceStore,
  conflict,
  newConnectionId,
  type AuthType,
  type BackendType,
  type PersistedConnection,
  type PersistedDoc,
  type PersistedModelPick,
  type PersistedSubagent,
  type PersistedUsage,
} from '../persistence/local-storage';
import { clearSessionKey, sessionKeyFor, setSessionKey } from '../persistence/session-keys';
import { TabStore } from '../persistence/tab-store';
import type { TicketAuth } from '../acp/transport/ticket-transport';
import { parseTokenHeaders } from '../acp/transport/token-endpoint';

/**
 * Owns one runtime per configured connection. With the auto-connect preference
 * on (the default) every enabled connection connects and lists when the app
 * loads; with it off, a collapsed connection has no socket. A connection
 * added from another tab gets a runtime here but no socket: auto-connect is a
 * load-time act, and this tab's rail has the row collapsed.
 */
@Injectable({ providedIn: 'root' })
export class ConnectionService implements ConnectionHost {
  private readonly persistence = inject(PersistenceStore);
  private readonly tab = inject(TabStore);

  private readonly runtimesInternal = signal<ConnectionRuntime[]>([]);
  /** Runtimes in the user's order. */
  readonly runtimes: Signal<ConnectionRuntime[]> = this.runtimesInternal;
  /** Connections grouped by effective host alias, with merged folder trees. */
  readonly hosts: Signal<HostGroup[]> = computed(() => buildHostGroups(this.runtimesInternal()));
  /**
   * Host projects whose rail rows are fully shown rather than previewed, keyed
   * by `hostProjectKey`. In memory so collapsing or reloading returns to the preview.
   */
  private readonly fullyShownHostProjects = signal<ReadonlySet<string>>(new Set());

  constructor() {
    this.reconcile(this.persistence.doc());
    // The runtimes follow the document from here on: this tab's writes below,
    // and another tab's through the store's `storage` listener.
    this.persistence.onChange((doc) => this.reconcile(doc));
    if (this.persistence.prefs().autoConnect) {
      for (const runtime of this.runtimesInternal()) {
        if (runtime.status() === 'disabled') continue;
        void runtime
          .ensureReady()
          .then(() => runtime.refresh())
          // A terminal failure opens its row (the pane states it) — a fresh
          // tab starts with every row collapsed, so the failure would show
          // nowhere else.
          .catch(() => runtime.revealFailure());
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.runtimesInternal().forEach((r) => r.ping()));
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible')
          this.runtimesInternal().forEach((r) => r.ping());
      });
      window.addEventListener('focus', () => {
        this.runtimesInternal().forEach((r) => r.refreshOnFocus());
      });
    }
  }

  get(id: string): ConnectionRuntime | undefined {
    return this.runtimesInternal().find((r) => r.id === id);
  }

  /**
   * Bring the runtimes in line with the shared document: give a runtime to a
   * connection that appeared (here or in another tab), follow a changed
   * config, and dispose the runtime of a connection that is gone. Called after
   * every document change; every step is a no-op when nothing differs.
   */
  private reconcile(doc: PersistedDoc): void {
    const byId = new Map(this.runtimesInternal().map((r) => [r.id, r] as const));
    const next: ConnectionRuntime[] = [];
    for (const config of doc.connections) {
      const runtime = byId.get(config.id);
      if (!runtime) {
        next.push(new ConnectionRuntime(this, config));
        continue;
      }
      byId.delete(config.id);
      if (!sameConfig(runtime.config, config)) runtime.applyConfig(config);
      // Another tab's cache finds its way in here: this tab never replays the
      // parent that announced it. `applyCache` adds only what this registry
      // does not know, unconfirmed.
      runtime.subagents.applyCache(doc.subagents[config.id] ?? []);
      next.push(runtime);
    }
    for (const runtime of byId.values()) runtime.dispose();
    // The document changes on every draft keystroke too, and a reconcile
    // that found nothing to do must not hand the rail a fresh array to
    // re-render for.
    const previous = this.runtimesInternal();
    if (previous.length === next.length && previous.every((r, i) => r === next[i])) return;
    this.runtimesInternal.set(next);
  }

  // -- connections (persisted, shared) ----------------------------------------

  /**
   * What the connections dialog saves: one write of every config field,
   * including the routing of the ticket key (the Basic password or the
   * shared key). A key saved with its section's *remember* consent goes
   * into the shared document; one saved without it goes into this tab's
   * `sessionStorage` only. Either way the key lives in exactly one
   * place, and clearing the field clears both —
   * `docs/decisions/key-storage.md`.
   *
   * An `id` of `''` adds a new connection; otherwise the named one is
   * edited, and false — with nothing written anywhere — means it was removed
   * in another tab since the dialog read it. The dialog shows that instead
   * of closing.
   */
  saveConnection(input: {
    id: string;
    name: string;
    url: string;
    hostAlias: string;
    enabled: boolean;
    order: number;
    backend: BackendType;
    auth: AuthType;
    username: string;
    key: string;
    /** The consent that puts the key in the shared document. */
    rememberKey: boolean;
    ticketEndpoint: string;
    ticketJsonPath: string;
    ticketSubprotocol: string;
    tokenUrl: string;
    tokenPath: string;
    expiresInPath: string;
    /** The mint's request headers, one Name: value pair per line; '' sends none. */
    tokenHeaders: string;
    fallbackMinutes: number | null;
  }): boolean {
    const ticketed = input.backend === 'ticket';
    const auth: AuthType = ticketed ? input.auth : 'none';
    const basic = auth === 'basic';
    const sharedKey = auth === 'shared-key';
    const tokenEndpoint = auth === 'token-endpoint';
    const typedKey = basic || sharedKey ? input.key.trim() : '';
    const config = {
      name: input.name.trim() || input.url.trim(),
      url: input.url.trim(),
      hostAlias: input.hostAlias.trim(),
      enabled: input.enabled,
      order: input.order,
      backend: input.backend,
      auth,
      username: basic ? input.username.trim() : '',
      key: input.rememberKey ? typedKey : '',
      ticketEndpoint: input.ticketEndpoint.trim(),
      ticketJsonPath: input.ticketJsonPath.trim(),
      ticketSubprotocol: input.ticketSubprotocol.trim(),
      tokenUrl: tokenEndpoint ? input.tokenUrl.trim() : '',
      tokenPath: tokenEndpoint ? input.tokenPath.trim() : '',
      expiresInPath: tokenEndpoint ? input.expiresInPath.trim() : '',
      tokenHeaders: tokenEndpoint ? input.tokenHeaders.trim() : '',
      fallbackMinutes:
        tokenEndpoint && typeof input.fallbackMinutes === 'number' && input.fallbackMinutes > 0
          ? input.fallbackMinutes
          : 0,
    };
    const id = input.id || newConnectionId();
    const result = this.persistence.mutate((doc) => {
      if (input.id) {
        if (!doc.connections.some((c) => c.id === input.id)) return conflict;
        return {
          ...doc,
          connections: doc.connections.map((c) => (c.id === input.id ? { ...config, id } : c)),
        };
      }
      return {
        ...doc,
        connections: [...doc.connections, { ...config, id, order: doc.connections.length }],
      };
    });
    if (result === conflict) return false;
    // The session key follows the doc: remembered keys leave it, forgotten
    // ones live in it, and a way of authenticating that types no key has no
    // key at all.
    if (typedKey && (basic || sharedKey) && !input.rememberKey) setSessionKey(id, typedKey);
    else clearSessionKey(id);
    return true;
  }

  /**
   * Edit a connection's config fields, key routing included, without the
   * dialog: a runtime patching what it already has. False, and nothing
   * written, when the connection is not in the stored document — removed from
   * another tab since it was read.
   */
  updateConnection(config: PersistedConnection): boolean {
    const result = this.persistence.mutate((doc) => {
      if (!doc.connections.some((c) => c.id === config.id)) return conflict;
      return {
        ...doc,
        connections: doc.connections.map((c) => (c.id === config.id ? config : c)),
      };
    });
    return result !== conflict;
  }

  /**
   * The credential a connect should present to the ticket
   * endpoint: the shared key from the shared document when it was
   * remembered, from this tab's session storage when it was not
   * (docs/decisions/key-storage.md), or the token endpoint's config — and
   * null for a plain socket: a standard backend, auth `none`, a typed
   * credential without a key, or a token endpoint without a URL. The
   * username and the key are the two stores' meeting; the token endpoint's
   * fields are no secrets and come straight from the document.
   */
  effectiveAuth(config: PersistedConnection): TicketAuth | null {
    if (config.backend !== 'ticket') return null;
    if (config.auth === 'basic' || config.auth === 'shared-key') {
      const key = config.key || sessionKeyFor(config.id);
      if (!key) return null;
      return config.auth === 'basic'
        ? { kind: 'basic', username: config.username ?? '', key }
        : { kind: 'shared-key', key };
    }
    if (config.auth === 'token-endpoint' && config.tokenUrl) {
      return {
        kind: 'token-endpoint',
        tokenUrl: config.tokenUrl,
        tokenPath: config.tokenPath ?? '',
        expiresInPath: config.expiresInPath ?? '',
        tokenHeaders: parseTokenHeaders(config.tokenHeaders ?? '').headers,
        fallbackMinutes: config.fallbackMinutes ?? 0,
      };
    }
    return null;
  }

  removeConnection(id: string): void {
    this.persistence.mutate((doc) => {
      if (!doc.connections.some((c) => c.id === id)) return doc;
      // A removed connection's caches go with it, in both documents.
      clearSessionKey(id);
      const subagents = { ...doc.subagents };
      delete subagents[id];
      const usage = { ...doc.usage };
      delete usage[id];
      const recentModels = { ...doc.recentModels };
      delete recentModels[id];
      const drafts = { ...doc.drafts };
      delete drafts[id];
      return {
        ...doc,
        connections: doc.connections.filter((c) => c.id !== id),
        subagents,
        usage,
        recentModels,
        drafts,
      };
    });
  }

  /** Apply a drag-to-reorder: the full list of ids in the new order. */
  reorder(ids: string[]): void {
    this.persistence.mutate((doc) => {
      const order = new Map(ids.map((id, i) => [id, i]));
      const connections = [...doc.connections]
        .sort((a, b) => (order.get(a.id) ?? a.order) - (order.get(b.id) ?? b.order))
        .map((c, i) => ({ ...c, order: i }));
      return { ...doc, connections };
    });
  }

  // -- usage cache (persisted, shared) -----------------------------------------

  /** The last usage report this browser received for a session, if any. */
  cachedUsage(connectionId: string, sessionId: string): PersistedUsage | undefined {
    return this.persistence.usage()[connectionId]?.[sessionId];
  }

  /**
   * Record a session's usage report in the shared cache. A write that would
   * change nothing is skipped, so two tabs holding the same session cannot
   * ping-pong their writes; a connection removed from another tab is not
   * resurrected by its cache.
   */
  persistUsage(connectionId: string, sessionId: string, report: PersistedUsage): void {
    this.persistence.mutate((doc) => {
      if (!doc.connections.some((c) => c.id === connectionId)) return doc;
      const stored = doc.usage[connectionId]?.[sessionId];
      if (
        stored &&
        stored.used === report.used &&
        stored.size === report.size &&
        stored.cost?.amount === report.cost?.amount &&
        stored.cost?.currency === report.cost?.currency &&
        stored.at === report.at
      ) {
        return doc;
      }
      const perConnection = { ...(doc.usage[connectionId] ?? {}) };
      perConnection[sessionId] = report;
      return { ...doc, usage: { ...doc.usage, [connectionId]: perConnection } };
    });
  }

  // -- recent models (persisted, shared) ---------------------------------------

  /** How many model picks a connection keeps: the picker's Recent group. */
  private static readonly RECENT_MODEL_PICKS = 5;

  /** The model picks the user last made on a connection, newest first. */
  cachedRecentModels(connectionId: string): PersistedModelPick[] {
    return this.persistence.recentModels()[connectionId] ?? [];
  }

  /**
   * Record one confirmed model pick: newest first, deduplicated, capped. A
   * write that would change nothing is skipped, so two tabs picking in
   * turn cannot ping-pong; a connection removed from another tab is not
   * resurrected by its picks.
   */
  persistModelPick(connectionId: string, configId: string, value: string): void {
    this.persistence.mutate((doc) => {
      if (!doc.connections.some((c) => c.id === connectionId)) return doc;
      const stored = doc.recentModels[connectionId] ?? [];
      if (stored[0]?.configId === configId && stored[0]?.value === value) return doc;
      const rest = stored.filter((p) => !(p.configId === configId && p.value === value));
      return {
        ...doc,
        recentModels: {
          ...doc.recentModels,
          [connectionId]: [{ configId, value }, ...rest].slice(
            0,
            ConnectionService.RECENT_MODEL_PICKS,
          ),
        },
      };
    });
  }

  /**
   * Replace a connection's picks — the new-session prune of what the agent
   * retired. Same no-op and no-resurrection rules as `persistModelPick`.
   */
  persistRecentModels(connectionId: string, picks: PersistedModelPick[]): void {
    this.persistence.mutate((doc) => {
      if (!doc.connections.some((c) => c.id === connectionId)) return doc;
      const stored = doc.recentModels[connectionId] ?? [];
      const same =
        stored.length === picks.length &&
        stored.every((p, i) => p.configId === picks[i]?.configId && p.value === picks[i]?.value);
      if (same) return doc;
      const recentModels = { ...doc.recentModels };
      if (picks.length === 0) delete recentModels[connectionId];
      else recentModels[connectionId] = picks;
      return { ...doc, recentModels };
    });
  }

  // -- subagent cache (persisted, shared) -------------------------------------

  /** The cached associations for a connection, as persisted. */
  cachedSubagents(connectionId: string): PersistedSubagent[] {
    return this.persistence.subagents()[connectionId] ?? [];
  }

  /**
   * Replace a connection's cached associations (called on each real change).
   * A connection removed from another tab is not resurrected by its cache, and
   * a write that would change nothing about the stored list is skipped, so
   * two tabs converging on the same cache cannot ping-pong.
   */
  persistSubagents(connectionId: string, list: PersistedSubagent[]): void {
    this.persistence.mutate((doc) => {
      if (!doc.connections.some((c) => c.id === connectionId)) return doc;
      if (sameSubagents(doc.subagents[connectionId] ?? [], list)) return doc;
      return { ...doc, subagents: { ...doc.subagents, [connectionId]: list } };
    });
  }

  // -- drafts (persisted, shared) ----------------------------------------------

  /** The unsent draft text this browser holds for a session; '' when none. */
  cachedDraft(connectionId: string, sessionId: string): string {
    return this.persistence.drafts()[connectionId]?.[sessionId] ?? '';
  }

  /**
   * Record (or clear, with '') a session's unsent draft text in the shared
   * document, as the composer types. A write that would change nothing is
   * skipped; a connection removed from another tab is not resurrected by
   * its drafts. Two tabs typing in one session disagree in the order they
   * write, and last write wins — the whole merge policy a draft needs.
   */
  persistDraft(connectionId: string, sessionId: string, text: string): void {
    this.persistence.mutate((doc) => {
      if (!doc.connections.some((c) => c.id === connectionId)) return doc;
      const stored = doc.drafts[connectionId]?.[sessionId] ?? '';
      if (stored === text) return doc;
      const perConnection = { ...(doc.drafts[connectionId] ?? {}) };
      if (text) perConnection[sessionId] = text;
      else delete perConnection[sessionId];
      const drafts = { ...doc.drafts };
      if (Object.keys(perConnection).length === 0) delete drafts[connectionId];
      else drafts[connectionId] = perConnection;
      return { ...doc, drafts };
    });
  }

  // -- rail state (per tab) ---------------------------------------------------

  isHostExpanded(alias: string): boolean {
    return this.tab.rail().hosts[alias] === true;
  }

  /** Expand a host row without triggering connect attempts (used for failure reveals and opens). */
  revealHost(alias: string): void {
    if (this.tab.rail().hosts[alias] === true) return;
    this.tab.updateRail({
      hosts: { ...this.tab.rail().hosts, [alias]: true },
    });
  }

  /** Expand or collapse a host row; expanding starts and refreshes its enabled connections. */
  setHostExpanded(alias: string, expanded: boolean): void {
    this.tab.updateRail({
      hosts: { ...this.tab.rail().hosts, [alias]: expanded },
    });
    if (!expanded) return;
    for (const runtime of this.runtimesInternal()) {
      if (effectiveHostAlias(runtime.config) !== alias) continue;
      if (runtime.status() === 'disabled') continue;
      void runtime
        .ensureReady()
        .then(() => runtime.refresh())
        .catch(() => {});
    }
  }

  isHostProjectExpanded(hostAlias: string, cwd: string): boolean {
    return this.tab.rail().projects[hostProjectKey(hostAlias, cwd)] === true;
  }

  setHostProjectExpanded(hostAlias: string, cwd: string, expanded: boolean): void {
    this.setHostProjectPathExpanded(hostAlias, [cwd], expanded);
  }

  /** Update the directories represented by a compact row or a reveal in one tab write. */
  setHostProjectPathExpanded(hostAlias: string, paths: readonly string[], expanded: boolean): void {
    const projects = this.tab.rail().projects;
    const keys = paths.map((cwd) => hostProjectKey(hostAlias, cwd));
    if (!expanded) {
      const fullyShown = this.fullyShownHostProjects();
      if (keys.some((key) => fullyShown.has(key))) {
        const nextShown = new Set(fullyShown);
        for (const key of keys) nextShown.delete(key);
        this.fullyShownHostProjects.set(nextShown);
      }
    }
    if (keys.every((key) => (projects[key] === true) === expanded)) return;
    const next = { ...projects };
    for (const key of keys) next[key] = expanded;
    this.tab.updateRail({ projects: next });
  }

  isHostProjectFullyShown(hostAlias: string, cwd: string): boolean {
    return this.fullyShownHostProjects().has(hostProjectKey(hostAlias, cwd));
  }

  setHostProjectFullyShown(hostAlias: string, cwd: string, shown: boolean): void {
    const key = hostProjectKey(hostAlias, cwd);
    const next = new Set(this.fullyShownHostProjects());
    if (shown === next.has(key)) return;
    if (shown) next.add(key);
    else next.delete(key);
    this.fullyShownHostProjects.set(next);
  }

  /** Ask ready (or already-matching) connections on a host to refresh one directory's sessions. */
  loadHostProjectSessions(hostAlias: string, cwd: string): void {
    const normalized = normalizeCwd(cwd);
    for (const runtime of this.runtimesInternal()) {
      if (effectiveHostAlias(runtime.config) !== hostAlias) continue;
      if (runtime.status() === 'disabled') continue;
      const hasProject = runtime.projects().some((p) => p.cwd === normalized);
      if (runtime.status() === 'ready' || hasProject) {
        void runtime.loadProjectSessions(cwd);
      }
    }
  }

  /** A parent session's subagent children are collapsed until expanded here. */
  isSubagentGroupExpanded(connectionId: string, parentSessionId: string): boolean {
    return this.tab.rail().subagents[subagentGroupKey(connectionId, parentSessionId)] === true;
  }

  setSubagentGroupExpanded(connectionId: string, parentSessionId: string, expanded: boolean): void {
    this.tab.updateRail({
      subagents: {
        ...this.tab.rail().subagents,
        [subagentGroupKey(connectionId, parentSessionId)]: expanded,
      },
    });
  }
}

/** `${connectionId}\u0000${parentSessionId}`, the tab document's subagent-group key. */
function subagentGroupKey(connectionId: string, parentSessionId: string): string {
  return `${connectionId}\u0000${parentSessionId}`;
}

/** Every field is a primitive, so a field added to the config is compared without being listed. */
function sameConfig(a: PersistedConnection, b: PersistedConnection): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof PersistedConnection>;
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function sameSubagents(a: PersistedSubagent[], b: PersistedSubagent[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((s) => [s.sessionId, s]));
  for (const s of a) {
    const other = byId.get(s.sessionId);
    if (!other) return false;
    if (
      other.parentSessionId !== s.parentSessionId ||
      other.title !== s.title ||
      other.description !== s.description ||
      other.cwd !== s.cwd ||
      other.source !== s.source ||
      (other.additionalDirectories?.join('\u0000') ?? '') !==
        (s.additionalDirectories?.join('\u0000') ?? '')
    ) {
      return false;
    }
  }
  return true;
}
