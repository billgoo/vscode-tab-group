import { describe, expect, test } from '@jest/globals';
import { Folder, isFolder, Tab, TreeItemType } from '../models/types';
import {
  createFileTree,
  findLongestCommonFilePathPrefixIndex,
  getFilePathDescription,
  getTabsUnderFolderPath,
} from '../utils/fileTree';

function createTab(id: string): Tab {
  return { type: TreeItemType.Tab, groupId: null, id };
}

describe('file tree', () => {
  test('uses the shared directory prefix as a compact root while preserving tab order', () => {
    const firstTab = createTab('first');
    const secondTab = createTab('second');
    const rootTab = createTab('root');

    const tree = createFileTree(
      [firstTab, secondTab, rootTab],
      tab =>
        ({
          first: ['src', 'providers', 'TreeView.ts'],
          second: ['src', 'providers', 'TreeDataProvider.ts'],
          root: ['README.md'],
        })[tab.id],
    );

    expect(tree).toHaveLength(2);
    expect(isFolder(tree[0])).toBe(true);
    const sharedFolder = tree[0] as Folder;
    expect(sharedFolder.label).toBe('src/providers');
    expect(sharedFolder.path).toEqual(['src', 'providers']);
    expect(sharedFolder.children).toEqual([firstTab, secondTab]);
    expect(tree[1]).toBe(rootTab);
  });

  test('shows branching levels below the shared prefix without repeating ancestors', () => {
    const firstTab = createTab('first');
    const secondTab = createTab('second');
    const tempTab = createTab('temp');

    const tree = createFileTree(
      [firstTab, secondTab, tempTab],
      tab =>
        ({
          first: ['project', 'docs', '.prompts', 'a.md'],
          second: ['project', 'docs', 'dsa', 'b.md'],
          temp: ['project', 'tmp', 'notes.md'],
        })[tab.id],
    );

    expect(tree).toHaveLength(1);
    expect((tree[0] as Folder).label).toBe('project');
    expect((tree[0] as Folder).children.map(child => (child as Folder).label)).toEqual([
      'docs',
      'tmp',
    ]);
    const docs = (tree[0] as Folder).children[0] as Folder;
    expect(docs.path).toEqual(['project', 'docs']);
    expect(docs.children.map(child => (child as Folder).label)).toEqual(['.prompts', 'dsa']);
  });

  test('identifies folders by their real path rather than by group', () => {
    const tab = createTab('tab');
    const tree = createFileTree([tab], () => ['docs', 'dsa', 'record.md']);

    expect((tree[0] as Folder).id).toBe('folder:["docs","dsa"]');
    expect((tree[0] as Folder).path).toEqual(['docs', 'dsa']);
  });

  test('leaves tabs without a directory as direct children', () => {
    const tab = createTab('readme');

    expect(createFileTree([tab], () => ['README.md'])).toEqual([tab]);
    expect(createFileTree([tab], () => undefined)).toEqual([tab]);
  });

  test('preserves the order of non-path tabs relative to folders', () => {
    const systemTab = createTab('system');
    const fileTab = createTab('file');

    const tree = createFileTree(
      [systemTab, fileTab],
      tab => ({ system: undefined, file: ['docs', 'a.md'] })[tab.id],
    );

    expect(tree).toHaveLength(2);
    expect(tree[0]).toBe(systemTab);
    expect((tree[1] as Folder).label).toBe('docs');
  });
});

describe('tabs under folder path', () => {
  test('collects tabs recursively from the real directory across groups', () => {
    const tabs = [
      { ...createTab('prompt'), groupId: null },
      { ...createTab('concepts'), groupId: 'group-1' },
      { ...createTab('record'), groupId: 'group-1' },
      { ...createTab('temp'), groupId: null },
    ];
    const paths: Record<string, string[]> = {
      prompt: ['docs', '.prompts', 'prompt.md'],
      concepts: ['docs', 'dsa', 'concepts.md'],
      record: ['docs', 'dsa', 'record.md'],
      temp: ['tmp', 'notes.md'],
    };

    expect(getTabsUnderFolderPath(tabs, tab => paths[tab.id], ['docs'])).toEqual(tabs.slice(0, 3));
    expect(getTabsUnderFolderPath(tabs, tab => paths[tab.id], ['docs', 'dsa'])).toEqual(
      tabs.slice(1, 3),
    );
    expect(getTabsUnderFolderPath(tabs, tab => paths[tab.id], [])).toEqual(tabs);
  });
});

describe('file path descriptions', () => {
  test('finds the final common segment without reordering the input', () => {
    const paths = [
      ['workspace', 'src', 'feature', 'index.ts'],
      ['workspace', 'src', 'shared', 'index.ts'],
      ['workspace', 'README.md'],
    ];

    expect(findLongestCommonFilePathPrefixIndex(paths)).toBe(0);
    expect(paths).toEqual([
      ['workspace', 'src', 'feature', 'index.ts'],
      ['workspace', 'src', 'shared', 'index.ts'],
      ['workspace', 'README.md'],
    ]);
  });

  test('returns negative one when there are no paths', () => {
    expect(findLongestCommonFilePathPrefixIndex([])).toBe(-1);
  });

  test('returns the shortest distinguishing parent path for duplicate file names', () => {
    const paths = [
      ['workspace', 'event-publisher-role', 'app.py'],
      ['workspace', 'cleanup-workflow', 'app.py'],
    ];

    expect(getFilePathDescription(paths[0], paths)).toBe('event-publisher-role');
    expect(getFilePathDescription(paths[1], paths)).toBe('cleanup-workflow');
  });

  test('expands the parent suffix only while shorter suffixes are ambiguous', () => {
    const paths = [
      ['workspace', 'feature', 'src', 'index.ts'],
      ['workspace', 'shared', 'src', 'index.ts'],
      ['workspace', 'tests', 'index.ts'],
    ];

    expect(getFilePathDescription(paths[0], paths)).toBe('feature/src');
    expect(getFilePathDescription(paths[1], paths)).toBe('shared/src');
    expect(getFilePathDescription(paths[2], paths)).toBe('tests');
  });

  test('omits the description when a filename is unique', () => {
    const path = ['workspace', 'src', 'unique.ts'];

    expect(getFilePathDescription(path, [path])).toBeUndefined();
  });
});
