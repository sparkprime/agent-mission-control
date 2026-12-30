/**
 * Groups connections by their effective host alias and folds their projects
 * into one folder tree per host. Two connections that share a host alias
 * share a directory layout, so their sessions appear side by side in the same
 * folder rows while each row retains its owning runtime and original `cwd`.
 */
import type { SessionSummary } from '../acp/model/types';
import type { ConnectionRuntime } from './connection-runtime';
import { normalizeCwd, type Project } from './project-index';

/** One session entry owned by a specific connection runtime. */
export interface HostSessionEntry {
  runtime: ConnectionRuntime;
  session: SessionSummary;
}

/** One root rail row across a host's merged directory, with its own connection's subagents. */
export interface HostRailSession {
  runtime: ConnectionRuntime;
  session: SessionSummary;
  children: HostSessionEntry[];
}

/** One directory on a host, combining every connection's sessions for that `cwd`. */
export interface HostProject {
  hostAlias: string;
  cwd: string;
  /** The folder name, with its parent added when two directories on a host share a basename. */
  label: string;
  /** The per-connection `Project` slices that contributed to this directory. */
  projects: Project[];
  /** Every session across contributing connections, newest first. */
  sessions: HostSessionEntry[];
  /** Root rows across contributing connections, newest first. */
  roots: HostRailSession[];
  /** Most recent session `updatedAt` across contributing connections. */
  lastActivity: string | null;
}

/** One host group: its alias, configured connections in user order, and merged directories. */
export interface HostGroup {
  alias: string;
  runtimes: ConnectionRuntime[];
  projects: HostProject[];
}

/** The default host alias derived from a WebSocket URL's hostname (ignoring scheme, port, path). */
export function defaultHostAlias(url: string): string {
  try {
    const hostname = new URL(url).hostname;
    return hostname || url.trim();
  } catch {
    return url.trim();
  }
}

/** The grouping alias for a connection: its trimmed override when set, else the URL's hostname. */
export function effectiveHostAlias(config: { url: string; hostAlias?: string }): string {
  const custom = config.hostAlias?.trim();
  return custom || defaultHostAlias(config.url);
}

/** `${hostAlias}\u0000${cwd}`, the tab document's host-folder expansion key. */
export function hostProjectKey(hostAlias: string, cwd: string): string {
  return `${hostAlias}\u0000${normalizeCwd(cwd)}`;
}

/** A host's enabled connections — the ones eligible to start a new session on that host. */
export function enabledHostRuntimes(runtimes: readonly ConnectionRuntime[]): ConnectionRuntime[] {
  return runtimes.filter((runtime) => runtime.config.enabled);
}

function labelFor(cwd: string, shared: boolean): string {
  const normalized = normalizeCwd(cwd);
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  const folder = parts[parts.length - 1] ?? normalized;
  if (shared && parts.length > 1) {
    return `${parts[parts.length - 2]}/${folder}`;
  }
  return folder;
}

function compareEntries(
  a: { session: SessionSummary; runtime: ConnectionRuntime },
  b: { session: SessionSummary; runtime: ConnectionRuntime },
): number {
  if (a.session.updatedAt && b.session.updatedAt) {
    const cmp = b.session.updatedAt.localeCompare(a.session.updatedAt);
    if (cmp !== 0) return cmp;
  } else if (a.session.updatedAt) {
    return -1;
  } else if (b.session.updatedAt) {
    return 1;
  }
  const titleCmp = (a.session.title ?? a.session.sessionId).localeCompare(
    b.session.title ?? b.session.sessionId,
  );
  if (titleCmp !== 0) return titleCmp;
  return a.runtime.id.localeCompare(b.runtime.id);
}

/**
 * Groups runtimes by effective host alias in first-seen connection order and
 * merges their per-connection project indexes by normalized `cwd`.
 */
export function buildHostGroups(runtimes: readonly ConnectionRuntime[]): HostGroup[] {
  const grouped = new Map<string, ConnectionRuntime[]>();
  for (const runtime of runtimes) {
    const alias = effectiveHostAlias(runtime.config);
    const list = grouped.get(alias);
    if (list) list.push(runtime);
    else grouped.set(alias, [runtime]);
  }

  const hosts: HostGroup[] = [];
  for (const [alias, hostRuntimes] of grouped) {
    const byCwd = new Map<string, { runtime: ConnectionRuntime; project: Project }[]>();
    for (const runtime of hostRuntimes) {
      for (const project of runtime.projects()) {
        const key = normalizeCwd(project.cwd);
        const list = byCwd.get(key);
        if (list) list.push({ runtime, project });
        else byCwd.set(key, [{ runtime, project }]);
      }
    }

    const basenames = new Map<string, number>();
    for (const cwd of byCwd.keys()) {
      const folder = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
      basenames.set(folder, (basenames.get(folder) ?? 0) + 1);
    }

    const projects: HostProject[] = [];
    for (const [cwd, slices] of byCwd) {
      const folder = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
      const sessions: HostSessionEntry[] = [];
      const roots: HostRailSession[] = [];
      for (const { runtime, project } of slices) {
        for (const session of project.sessions) sessions.push({ runtime, session });
        for (const root of project.roots) {
          roots.push({
            runtime,
            session: root.session,
            children: root.children.map((child) => ({ runtime, session: child })),
          });
        }
      }
      sessions.sort(compareEntries);
      roots.sort(compareEntries);
      projects.push({
        hostAlias: alias,
        cwd,
        label: labelFor(cwd, (basenames.get(folder) ?? 0) > 1),
        projects: slices.map((slice) => slice.project),
        sessions,
        roots,
        lastActivity: sessions.find((entry) => entry.session.updatedAt)?.session.updatedAt ?? null,
      });
    }

    projects.sort((a, b) => {
      if (a.lastActivity && b.lastActivity) return b.lastActivity.localeCompare(a.lastActivity);
      if (a.lastActivity) return -1;
      if (b.lastActivity) return 1;
      return a.label.localeCompare(b.label);
    });

    hosts.push({ alias, runtimes: hostRuntimes, projects });
  }
  return hosts;
}
