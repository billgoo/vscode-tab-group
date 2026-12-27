import { Folder, Tab, TreeItemType } from '../models/types';

export type FileTreeItem = Folder | Tab;

export function findLongestCommonFilePathPrefixIndex(
  filePathArrays: ReadonlyArray<ReadonlyArray<string>>,
): number {
  if (filePathArrays.length === 0) {
    return -1;
  }

  const minLength = Math.min(...filePathArrays.map(filePathArray => filePathArray.length));

  for (let index = 0; index < minLength; index++) {
    const segment = filePathArrays[0][index];
    if (filePathArrays.some(filePathArray => filePathArray[index] !== segment)) {
      return index - 1;
    }
  }

  return minLength - 1;
}

export function getFilePathDescription(
  filePath: ReadonlyArray<string>,
  relatedFilePaths: ReadonlyArray<ReadonlyArray<string>>,
): string | undefined {
  if (relatedFilePaths.length < 2) {
    return undefined;
  }

  const parentPath = filePath.slice(0, -1);
  for (let segmentCount = 1; segmentCount <= parentPath.length; segmentCount++) {
    const suffix = parentPath.slice(-segmentCount);
    const matchingPathCount = relatedFilePaths.filter(candidate => {
      const candidateParent = candidate.slice(0, -1);
      const candidateSuffix = candidateParent.slice(-segmentCount);
      return (
        candidateSuffix.length === suffix.length &&
        candidateSuffix.every((segment, index) => segment === suffix[index])
      );
    }).length;
    if (matchingPathCount <= 1) {
      return suffix.join('/');
    }
  }

  return parentPath.length > 0 ? parentPath.join('/') : undefined;
}

function createFolder(
  path: readonly string[],
  label: string,
  children: FileTreeItem[] = [],
): Folder {
  return {
    type: TreeItemType.Folder,
    id: `folder:${JSON.stringify(path)}`,
    label,
    path,
    children,
  };
}

function getCommonDirectoryPrefix(paths: readonly (readonly string[])[]): string[] {
  const directories = paths.map(path => path.slice(0, -1));
  const minLength = Math.min(...directories.map(directory => directory.length));
  const prefix: string[] = [];
  for (let index = 0; index < minLength; index++) {
    const segment = directories[0][index];
    if (directories.some(directory => directory[index] !== segment)) {
      break;
    }
    prefix.push(segment);
  }
  return prefix;
}

function compactFolders(items: readonly FileTreeItem[]): FileTreeItem[] {
  return items.map(item => {
    if (!item || item.type !== TreeItemType.Folder) {
      return item;
    }

    let label = item.label;
    let path = item.path;
    let children = compactFolders(item.children);
    while (children.length === 1 && children[0].type === TreeItemType.Folder) {
      const child = children[0];
      label = `${label}/${child.label}`;
      path = child.path;
      children = child.children;
    }
    return createFolder(path, label, children);
  });
}

function getFirstTabIndex(item: FileTreeItem, indexByTabId: ReadonlyMap<string, number>): number {
  if (item.type !== TreeItemType.Folder) {
    return indexByTabId.get(item.id) ?? Number.MAX_SAFE_INTEGER;
  }
  return Math.min(...item.children.map(child => getFirstTabIndex(child, indexByTabId)));
}

/**
 * Builds a single tree from workspace-relative paths. The longest common directory
 * prefix becomes the root folder so shared ancestor levels are not repeated, and
 * chains of single-child folders are displayed compactly.
 */
export function createFileTree(
  tabs: readonly Tab[],
  getPath: (tab: Tab) => readonly string[] | undefined,
): FileTreeItem[] {
  const entries: Array<{ tab: Tab; index: number; path: readonly string[] | undefined }> = tabs.map(
    (tab, index) => ({
      tab,
      index,
      path: getPath(tab)?.filter(segment => segment.length > 0),
    }),
  );
  const pathEntries = entries.filter(
    (entry): entry is { tab: Tab; index: number; path: readonly string[] } =>
      entry.path !== undefined && entry.path.length >= 2,
  );
  const rootEntries = entries.filter(entry => entry.path === undefined || entry.path.length < 2);

  if (pathEntries.length === 0) {
    return rootEntries.map(entry => entry.tab);
  }

  const commonPrefix = getCommonDirectoryPrefix(pathEntries.map(entry => entry.path));
  const roots: FileTreeItem[] = [];
  const folders = new Map<string, Folder>();
  let children = roots;

  if (commonPrefix.length > 0) {
    const rootFolder = createFolder(commonPrefix, commonPrefix.join('/'));
    roots.push(rootFolder);
    folders.set(JSON.stringify(commonPrefix), rootFolder);
    children = rootFolder.children;
  }

  for (const entry of pathEntries) {
    let currentChildren = children;
    let folderPath = commonPrefix;
    for (const label of entry.path.slice(commonPrefix.length, -1)) {
      folderPath = [...folderPath, label];
      const key = JSON.stringify(folderPath);
      let folder = folders.get(key);
      if (!folder) {
        folder = createFolder(folderPath, label);
        folders.set(key, folder);
        currentChildren.push(folder);
      }
      currentChildren = folder.children;
    }
    currentChildren.push(entry.tab);
  }

  const indexByTabId = new Map(entries.map(entry => [entry.tab.id, entry.index]));
  const compactedRoots = compactFolders(roots);
  return [...compactedRoots, ...rootEntries.map(entry => entry.tab)].sort(
    (left, right) => getFirstTabIndex(left, indexByTabId) - getFirstTabIndex(right, indexByTabId),
  );
}

/**
 * Returns every tab whose path starts with the given folder path, regardless of
 * which live group the tab belongs to.
 */
export function getTabsUnderFolderPath<T>(
  tabs: readonly T[],
  getPath: (tab: T) => readonly string[] | undefined,
  folderPath: readonly string[],
): T[] {
  return tabs.filter(tab => {
    const path = getPath(tab)?.filter(segment => segment.length > 0);
    return (
      path !== undefined &&
      path.length > folderPath.length &&
      folderPath.every((segment, index) => path[index] === segment)
    );
  });
}
