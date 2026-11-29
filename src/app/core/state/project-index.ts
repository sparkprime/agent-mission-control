/**
 * Derives a connection's projects from its session list. ACP has no project
 * concept: a project here is a distinct `cwd` on a connection, so
 *
 * - a path with no sessions is not a project;
 * - the same path on two connections is two projects, and two worktrees of
 *   one repository are two projects;
 * - paths are grouped on the exact string, after trimming a trailing slash
 *   (agents may normalise paths differently, and we do not second-guess them).
 *
 * Ordering: sessions by `updatedAt` descending, those without one last and by
 * title; projects by their most recent session. Connections are ordered by the
 * user (`ConnectionService.reorder`).
 *
 * The list the index is built from is whatever `ConnectionRuntime` has paged
 * in, so a project's sessions may be incomplete until the project is expanded
 * and its own list loaded.
 */
import type { SessionSummary, SubagentAssociation } from '../acp/model/types';

export interface Project {
  /** The connection this project belongs to. */
  connectionId: string;
  cwd: string;
  /** The folder name, with its parent added when two projects on a connection share a folder name. */
  label: string;
  /** Every session of the project, nested children included. */
  sessions: SessionSummary[];
  /**
   * Root sessions in rail order, each with its nested subagent children. A
   * child nests under its parent, with the exceptions in `buildProjectIndex`.
   */
  roots: RailSession[];
  /** Most recent session `updatedAt` (for ordering projects). */
  lastActivity: string | null;
}

/** One rail row: a session and, indented beneath it, its subagent children. */
interface RailSession {
  session: SessionSummary;
  children: SessionSummary[];
}

export function projectKey(connectionId: string, cwd: string): string {
  return `${connectionId}\u0000${normalizeCwd(cwd)}`;
}

/** The grouping key for a `cwd`: trimmed, without a trailing separator. */
export function normalizeCwd(cwd: string): string {
  const trimmed = cwd.trim();
  if (trimmed.length > 1 && (trimmed.endsWith('/') || trimmed.endsWith('\\'))) {
    return trimmed.replace(/[\\/]+$/, '');
  }
  return trimmed;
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

/**
 * Subagent children nest under their parent's row, never as root rows. A
 * listed child keeps its own summary, whichever project its `cwd` falls in; an
 * unlisted (announced-only) child is synthesised from its association into its
 * parent's project.
 *
 * A child nests only under a parent that is a root row of the same project.
 * If the parent is in another project (a child moves to its own worktree),
 * deleted, or unknown, the child stays a root row: a row the user can still
 * open beats one that vanished. Nesting is one level deep, so a child of a
 * child is a root row too.
 */
export function buildProjectIndex(
  connectionId: string,
  sessions: readonly SessionSummary[],
  associations: ReadonlyMap<string, SubagentAssociation> = new Map(),
): Project[] {
  const childIds = new Set<string>();
  for (const assoc of associations.values()) childIds.add(assoc.sessionId);

  const groups = new Map<string, SessionSummary[]>();
  const push = (summary: SessionSummary) => {
    const key = normalizeCwd(summary.cwd);
    const list = groups.get(key);
    if (list) {
      if (!list.some((s) => s.sessionId === summary.sessionId)) list.push(summary);
    } else {
      groups.set(key, [summary]);
    }
  };
  for (const session of sessions) push(session);

  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  for (const assoc of associations.values()) {
    if (byId.has(assoc.sessionId)) continue; // listed: grouped by its own cwd
    const parent = byId.get(assoc.parentSessionId);
    if (!parent) continue; // no parent row anywhere to nest under
    push({
      sessionId: assoc.sessionId,
      cwd: parent.cwd,
      title: assoc.title,
      updatedAt: null,
    });
  }

  const basenames = new Map<string, number>();
  for (const cwd of groups.keys()) {
    const folder = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
    basenames.set(folder, (basenames.get(folder) ?? 0) + 1);
  }

  const projects: Project[] = [];
  for (const [cwd, list] of groups) {
    const ordered = orderSessions(list);
    const folder = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
    const rootIds = new Set(
      ordered.filter((s) => !childIds.has(s.sessionId)).map((s) => s.sessionId),
    );
    const nested = new Set<string>();
    for (const assoc of associations.values()) {
      if (rootIds.has(assoc.parentSessionId)) nested.add(assoc.sessionId);
    }
    projects.push({
      connectionId,
      cwd,
      label: labelFor(cwd, (basenames.get(folder) ?? 0) > 1),
      sessions: ordered,
      roots: nestChildren(
        ordered.filter((s) => !nested.has(s.sessionId)),
        sessions,
        associations,
      ),
      lastActivity: ordered.find((s) => s.updatedAt)?.updatedAt ?? null,
    });
  }

  projects.sort((a, b) => {
    if (a.lastActivity && b.lastActivity) return b.lastActivity.localeCompare(a.lastActivity);
    if (a.lastActivity) return -1;
    if (b.lastActivity) return 1;
    return a.label.localeCompare(b.label);
  });
  return projects;
}

/** Pairs each root with its children, found among all of the connection's sessions. */
function nestChildren(
  roots: readonly SessionSummary[],
  all: readonly SessionSummary[],
  associations: ReadonlyMap<string, SubagentAssociation>,
): RailSession[] {
  const byId = new Map(all.map((s) => [s.sessionId, s]));
  const childrenByParent = new Map<string, SessionSummary[]>();
  for (const assoc of associations.values()) {
    const summary = byId.get(assoc.sessionId) ?? {
      sessionId: assoc.sessionId,
      cwd: assoc.cwd ?? '',
      title: assoc.title,
      updatedAt: null,
    };
    const list = childrenByParent.get(assoc.parentSessionId);
    if (list) {
      if (!list.some((s) => s.sessionId === summary.sessionId)) list.push(summary);
    } else {
      childrenByParent.set(assoc.parentSessionId, [summary]);
    }
  }
  return roots.map((session) => ({
    session,
    children: orderSessions(childrenByParent.get(session.sessionId) ?? []),
  }));
}

/** `updatedAt` descending; sessions without one last, by title. */
function orderSessions(sessions: readonly SessionSummary[]): SessionSummary[] {
  return [...sessions].sort((a, b) => {
    if (a.updatedAt && b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    if (a.updatedAt) return -1;
    if (b.updatedAt) return 1;
    return (a.title ?? a.sessionId).localeCompare(b.title ?? b.sessionId);
  });
}
