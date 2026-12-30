/** Builds the rail's directory hierarchy from known projects, without resolving host paths. */
import type { Project } from './project-index';

interface Directory {
  cwd: string;
  name: string;
  volume: boolean;
}

interface Folder<P extends { cwd: string } = Project> extends Directory {
  project?: P;
  children: Map<string, Folder<P>>;
}

/** The route and the tree use the same lexical prefixes, including on a deep link before listing. */
export function projectDirectories(cwd: string): Directory[] {
  const windowsVolume = /^(?:[\\/]{2}[^\\/]+[\\/]+[^\\/]+|[a-z]:)/i.exec(cwd)?.[0];
  const volume = windowsVolume ?? /^\/+/.exec(cwd)?.[0] ?? '';
  const names = windowsVolume ? /[^\\/]+/g : /[^/]+/g;
  const directories: Directory[] = [];
  if (volume) directories.push({ cwd: volume, name: volume, volume: true });
  for (const match of cwd.slice(volume.length).matchAll(names)) {
    const name = match[0];
    directories.push({
      cwd: cwd.slice(0, volume.length + match.index + name.length),
      name,
      volume: false,
    });
  }
  // Keep even an unusual agent-supplied path addressable by its exact project key.
  if (directories.at(-1)?.cwd !== cwd) directories.push({ cwd, name: cwd, volume: false });
  return directories;
}

export function projectFolders<P extends { cwd: string }>(projects: readonly P[]): Folder<P>[] {
  const roots = new Map<string, Folder<P>>();
  for (const project of projects) {
    let children = roots;
    let folder: Folder<P> | undefined;
    for (const directory of projectDirectories(project.cwd)) {
      folder = children.get(directory.cwd);
      if (!folder) {
        folder = { ...directory, children: new Map() };
        children.set(folder.cwd, folder);
      }
      children = folder.children;
    }
    if (folder) folder.project = project;
  }
  // A volume without sessions doesn't need a row of its own; top-level labels include its path.
  return [...roots.values()].flatMap((root) =>
    root.volume && !root.project ? [...root.children.values()] : [root],
  );
}

interface ProjectRow<P extends { cwd: string } = Project> {
  cwd: string;
  label: string;
  depth: number;
  project: P;
  children: TreeRow<P>[];
}

export interface FolderRow<P extends { cwd: string } = Project> {
  cwd: string;
  label: string;
  depth: number;
  project?: never;
  paths: string[];
  expanded: boolean;
  children: TreeRow<P>[];
}

type TreeRow<P extends { cwd: string } = Project> = ProjectRow<P> | FolderRow<P>;

/**
 * The rows of the rail's folder tree. A directory's nested rows — projects
 * and folders alike — are among them only while that directory is expanded,
 * so every chevron carries the whole branch beneath its row.
 */
export function visibleFolderRows<P extends { cwd: string }>(
  roots: readonly Folder<P>[],
  isExpanded: (cwd: string) => boolean,
): TreeRow<P>[] {
  function branch(siblings: readonly Folder<P>[], depth: number): TreeRow<P>[] {
    const sorted = [...siblings].sort(
      (a, b) => a.name.localeCompare(b.name) || a.cwd.localeCompare(b.cwd),
    );
    return sorted.map((folder) => {
      const label = depth === 0 ? folder.cwd : folder.name;
      if (folder.project) {
        return {
          cwd: folder.cwd,
          label,
          depth,
          project: folder.project,
          children: isExpanded(folder.cwd) ? branch([...folder.children.values()], depth + 1) : [],
        };
      }
      let end = folder;
      const paths = [folder.cwd];
      while (end.children.size === 1) {
        const [child] = end.children.values();
        if (child.project) break;
        end = child;
        paths.push(end.cwd);
      }
      const expanded = paths.every(isExpanded);
      return {
        cwd: folder.cwd,
        label: label + end.cwd.slice(folder.cwd.length),
        depth,
        paths,
        expanded,
        children: expanded ? branch([...end.children.values()], depth + 1) : [],
      };
    });
  }
  return branch(roots, 0);
}
