/** Builds the rail's directory hierarchy from known projects, without resolving host paths. */
import type { Project } from './project-index';

interface Directory {
  cwd: string;
  name: string;
  volume: boolean;
}

interface Folder extends Directory {
  project?: Project;
  children: Map<string, Folder>;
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

export function projectFolders(projects: readonly Project[]): Folder[] {
  const roots = new Map<string, Folder>();
  for (const project of projects) {
    let children = roots;
    let folder: Folder | undefined;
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

interface ProjectRow {
  cwd: string;
  label: string;
  depth: number;
  project: Project;
  children: TreeRow[];
}

export interface FolderRow {
  cwd: string;
  label: string;
  depth: number;
  project?: never;
  paths: string[];
  expanded: boolean;
  children: TreeRow[];
}

type TreeRow = ProjectRow | FolderRow;

/**
 * The rows of the rail's folder tree. A project's nested projects and
 * folders are always among them: the tree shows the directory structure
 * unconditionally, and only a node's sessions wait behind its chevron.
 */
export function visibleFolderRows(
  roots: readonly Folder[],
  isExpanded: (cwd: string) => boolean,
): TreeRow[] {
  function branch(siblings: readonly Folder[], depth: number): TreeRow[] {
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
          children: branch([...folder.children.values()], depth + 1),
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

/** One directory beneath a browse page: where its link goes and what it is called. */
export interface ChildDirectory {
  path: string;
  label: string;
}

function findFolder(roots: readonly Folder[], cwd: string): Folder | undefined {
  let children = new Map(roots.map((folder) => [folder.cwd, folder]));
  let node: Folder | undefined;
  for (const directory of projectDirectories(cwd)) {
    const next = children.get(directory.cwd);
    if (!next) {
      // A volume without its own project is flattened out of the roots, so
      // the first, volume directory of a lookup can be nowhere to find.
      if (node === undefined && directory.volume) continue;
      return undefined;
    }
    node = next;
    children = node.children;
  }
  return node;
}

/**
 * The directories one branch below `cwd`, for the browse page of a node:
 * group-only chains are compacted the way the rail compacts them, and the
 * row's path is where the chain ends — a project when it holds one, the
 * branch point when it does not.
 */
export function childDirectories(projects: readonly Project[], cwd: string): ChildDirectory[] {
  const node = findFolder(projectFolders(projects), cwd);
  if (!node) return [];
  return [...node.children.values()]
    .sort((a, b) => a.name.localeCompare(b.name) || a.cwd.localeCompare(b.cwd))
    .map((child): ChildDirectory => {
      let end = child;
      const names = [child.name];
      while (!end.project && end.children.size === 1) {
        const [next] = end.children.values();
        if (next.project) break;
        end = next;
        names.push(end.name);
      }
      return { path: end.cwd, label: names.join('/') };
    });
}
