import * as assert from 'assert';
import { suite, test } from 'mocha';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { SavedGroup, SavedTextTab } from '../../models/SavedGroup';
import { Folder, Group, isFolder, isGroup, Tab, TreeItemType } from '../../models/types';
import {
  getHandler,
  getNormalizedTabId,
  matchesTabId,
  reopenSavedTab,
  toSavedTab,
} from '../../providers/TabTypeHandler';
import { RecentTabsTreeDataProvider } from '../../providers/RecentTabsTreeDataProvider';
import {
  getNativeTabs,
  RecentTabsTreeMimeType,
  TabDropMimeType,
  TreeDataProvider,
} from '../../providers/TreeDataProvider';
import { RecentTabs } from '../../services/RecentTabs';
import { SavedGroupsTreeDataProvider } from '../../providers/SavedGroupsTreeDataProvider';
import { SavedGroupsStore } from '../../services/SavedGroupsStore';
import { findActiveItem } from '../../utils/tabSelection';
import { ContextKeys, getContext } from '../../utils/context';
import { setTabDecoration } from '../../utils/tabDecoration';

function getOpenTabIds(): Set<string> {
  return new Set(
    vscode.window.tabGroups.all
      .flatMap(tabGroup => tabGroup.tabs)
      .flatMap(tab => {
        try {
          return [getNormalizedTabId(tab)];
        } catch {
          return [];
        }
      }),
  );
}

function getOpenTab(tabId: string): vscode.Tab | undefined {
  return vscode.window.tabGroups.all
    .flatMap(tabGroup => tabGroup.tabs)
    .find(tab => {
      try {
        return getNormalizedTabId(tab) === tabId;
      } catch {
        return false;
      }
    });
}

async function closeTabs(tabIds: readonly string[]): Promise<void> {
  const ids = new Set(tabIds);
  const tabs = vscode.window.tabGroups.all
    .flatMap(tabGroup => tabGroup.tabs)
    .filter(tab => {
      try {
        return ids.has(getNormalizedTabId(tab));
      } catch {
        return false;
      }
    });
  await vscode.window.tabGroups.close(tabs);
}

function createSavedTextTab(uri: vscode.Uri): SavedTextTab {
  return { kind: 'text', id: uri.toString(), uri: uri.toString() };
}

suite('Tab Group extension', () => {
  test('shows group colors only on icons when creating and refreshing rows', () => {
    const provider = new TreeDataProvider();
    const group: Group = {
      type: TreeItemType.Group,
      id: 'color-description-test',
      label: '',
      colorId: 'charts.blue',
      collapsed: false,
      children: [],
    };

    try {
      const item = provider.getTreeItem(group);
      assert.equal(item.description, undefined);
      assert.ok(item.iconPath instanceof vscode.ThemeIcon);
      assert.equal(item.iconPath.color?.id, 'terminal.ansiBrightBlue');

      group.colorId = 'charts.green';
      group.label = 'Named group';
      const refreshedItem = provider.getTreeItem(group);
      assert.strictEqual(refreshedItem, item);
      assert.equal(refreshedItem.label, 'Named group');
      assert.equal(refreshedItem.description, undefined);
      assert.ok(refreshedItem.iconPath instanceof vscode.ThemeIcon);
      assert.equal(refreshedItem.iconPath.color?.id, 'terminal.ansiBrightGreen');
    } finally {
      provider.dispose();
    }
  });

  test('keeps legacy duplicate-name groups distinct across renames and refreshes', () => {
    const provider = new TreeDataProvider();
    const groups: Group[] = ['first-group', 'second-group'].map((id, index) => ({
      type: TreeItemType.Group,
      id,
      label: '1',
      colorId: 'charts.blue',
      collapsed: index === 0,
      children: [],
    }));

    try {
      const items = groups.map(group => provider.getTreeItem(group));
      assert.notStrictEqual(items[0], items[1]);
      assert.deepStrictEqual(
        items.map(item => item.id),
        groups.map(group => group.id),
      );
      assert.deepStrictEqual(
        items.map(item => item.label),
        ['1', '1'],
      );
      assert.equal(items[0].collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
      assert.equal(items[1].collapsibleState, vscode.TreeItemCollapsibleState.Expanded);

      groups[0].label = 'Renamed';
      assert.strictEqual(provider.getTreeItem(groups[0]), items[0]);
      assert.equal(items[0].id, groups[0].id);
      assert.equal(items[0].label, 'Renamed');

      groups[0].label = groups[1].label;
      provider.triggerRerender();
      for (const group of groups.slice().reverse()) {
        const item = provider.getTreeItem(group);
        assert.equal(item.id, group.id);
        assert.equal(item.label, group.label);
        assert.equal(
          item.collapsibleState,
          group.collapsed
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.Expanded,
        );
      }
    } finally {
      provider.dispose();
    }
  });

  test('rejects duplicate group names without publishing state changes', () => {
    const provider = new TreeDataProvider();
    const groups: Group[] = ['1', '2'].map((label, index) => {
      const id = `name-validation-group-${index}`;
      return {
        type: TreeItemType.Group,
        id,
        label,
        colorId: 'charts.blue',
        collapsed: false,
        children: [{ type: TreeItemType.Tab, id: `name-validation-tab-${index}`, groupId: id }],
      };
    });
    provider.setState(groups);
    let changes = 0;
    const listener = provider.onDidChangeState(() => changes++);

    try {
      const before = JSON.stringify(provider.getState());
      assert.equal(
        provider.validateGroupName(groups[1], ' 1 '),
        'A group with this name already exists.',
      );
      assert.equal(provider.validateGroupName(groups[1], ' 2 '), undefined);
      assert.equal(provider.renameGroup(groups[1], ' 1 '), false);
      assert.equal(JSON.stringify(provider.getState()), before);
      assert.equal(changes, 0);

      assert.equal(provider.renameGroup(groups[1], ' 3 '), true);
      assert.equal(groups[1].label, '3');
      assert.equal(changes, 1);
      assert.equal(provider.getTreeItem(groups[1]).id, groups[1].id);

      assert.equal(provider.renameGroup(groups[0], ''), true);
      assert.equal(groups[0].label, 'Group 1');
      assert.equal(provider.renameGroup(groups[1], ' '), true);
      assert.equal(groups[1].label, 'Group 2');
      assert.equal(changes, 3);
      assert.equal(provider.getTreeItem(groups[1]).id, groups[1].id);
    } finally {
      listener.dispose();
      provider.dispose();
    }
  });

  test('exposes readable group command IDs and retains compatibility aliases', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group')!;
    await extension.activate();
    const commands = await vscode.commands.getCommands(true);
    const commandIds = [
      'tabsTreeView.tab.removeFromGroup',
      'tabsTreeView.group.ungroup',
      'tabsTreeView.tab.ungroup',
      'tabsTreeView.group.cancelGroup',
    ];
    assert.deepStrictEqual(
      commandIds.filter(command => commands.includes(command)),
      commandIds,
    );
    const contributedCommands = extension.packageJSON.contributes.commands as Array<{
      command: string;
      title: string;
    }>;
    assert.deepStrictEqual(
      contributedCommands
        .filter(command => commandIds.includes(command.command))
        .map(({ command, title }) => ({ command, title })),
      [
        { command: commandIds[0], title: 'Remove from Group' },
        { command: commandIds[1], title: 'Ungroup' },
      ],
    );
    const menus = extension.packageJSON.contributes.menus as Record<
      string,
      Array<{ command: string }>
    >;
    assert.deepStrictEqual(
      Object.values(menus)
        .flat()
        .filter(menu => commandIds.slice(2).includes(menu.command)),
      [],
    );
  });

  test('exposes tab and group actions in both hover and context menus', () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group')!;
    const menus = extension.packageJSON.contributes.menus['view/item/context'] as Array<{
      command: string;
      when: string;
      group: string;
    }>;
    const liveViews = 'view =~ /^(tabsTreeView|recentTabsTreeView)$/';
    const groupWhen = `${liveViews} && viewItem =~ /^group-sort-/`;
    const actions = [
      {
        command: 'tabsTreeView.tab.removeFromGroup',
        when: `${liveViews} && viewItem == 'grouped-tab'`,
        groups: ['inline@0', '1_manage@0'],
      },
      {
        command: 'tabsTreeView.tab.close',
        when: `${liveViews} && viewItem =~ /^(tab|grouped-tab)$/`,
        groups: ['inline@1', '2_close@0'],
      },
      {
        command: 'tabsTreeView.group.rename',
        when: groupWhen,
        groups: ['inline@0', '1_manage@0'],
      },
      {
        command: 'tabsTreeView.group.ungroup',
        when: groupWhen,
        groups: ['inline@4', '1_manage@1'],
      },
      {
        command: 'tabsTreeView.group.close',
        when: groupWhen,
        groups: ['inline@5', '2_close@0'],
      },
      {
        command: 'tabsTreeView.savedTab.delete',
        when: "view == savedGroupsTreeView && viewItem == 'saved-tab'",
        groups: ['inline@1', '2_close@0'],
      },
    ];

    for (const { command, when, groups } of actions) {
      assert.deepStrictEqual(
        menus.filter(menu => menu.command === command),
        groups.map(group => ({ command, when, group })),
        `${command} should have matching inline and context-menu contributions`,
      );
    }
  });

  test('adds saved groups and files to chat without reopening or modifying them', async () => {
    await vscode.extensions.getExtension('jiapeiyao.tab-group')!.activate();
    const firstUri = vscode.Uri.file(join(tmpdir(), 'tab-group-chat-saved.md'));
    const secondUri = vscode.Uri.parse('vscode-remote://ssh-remote+workspace/project/notes.md');
    const savedGroup: SavedGroup = {
      id: 'saved-chat-test',
      name: 'Saved chat test',
      groupLabel: 'Saved chat test',
      colorId: 'blue',
      collapsed: true,
      tabs: [
        createSavedTextTab(firstUri),
        {
          kind: 'textDiff',
          id: 'saved-chat-diff',
          originalUri: 'git:/project/notes.md',
          modifiedUri: secondUri.toString(),
          label: 'Saved diff',
        },
        createSavedTextTab(vscode.Uri.parse('git:/project/unsupported.md')),
      ],
    };
    const child = { savedGroup, savedTab: savedGroup.tabs[0] };
    const otherGroup: SavedGroup = { ...savedGroup, id: 'other-saved-chat-test' };
    const originalSnapshot = JSON.stringify(savedGroup);
    const originalTabIds = getOpenTabIds();
    const calls: string[][] = [];
    const attachmentCommand = vscode.commands.registerCommand(
      'workbench.action.chat.attachFile',
      (resource: vscode.Uri, resources: vscode.Uri[]) => {
        assert.equal(resource.toString(), resources[0].toString());
        calls.push(resources.map(uri => uri.toString()));
      },
    );

    try {
      await vscode.commands.executeCommand('tabsTreeView.addToChat', savedGroup);
      await vscode.commands.executeCommand('tabsTreeView.addToChat', child);
      await vscode.commands.executeCommand('tabsTreeView.addToChat', savedGroup, [
        savedGroup,
        child,
        otherGroup,
      ]);
      await vscode.commands.executeCommand('tabsTreeView.addToChat', child, [otherGroup]);

      assert.deepStrictEqual(calls, [
        [firstUri.toString(), secondUri.toString()],
        [firstUri.toString()],
        [firstUri.toString(), secondUri.toString()],
        [firstUri.toString()],
      ]);
      assert.deepStrictEqual(getOpenTabIds(), originalTabIds);
      assert.equal(JSON.stringify(savedGroup), originalSnapshot);
    } finally {
      attachmentCommand.dispose();
    }
  });

  test('adds tabs and groups to chat in a single deduplicated attachment call', async () => {
    await vscode.extensions.getExtension('jiapeiyao.tab-group')!.activate();
    const root = vscode.Uri.file(join(__dirname, '../../..'));
    const firstUri = vscode.Uri.joinPath(root, 'README.md');
    const secondUri = vscode.Uri.joinPath(root, 'package.json');
    const virtualUri = vscode.Uri.parse('tab-group-chat-test:/virtual.ts');
    const existingIds = getOpenTabIds();
    const calls: string[][] = [];
    const contentProvider = vscode.workspace.registerTextDocumentContentProvider(
      virtualUri.scheme,
      { provideTextDocumentContent: () => 'Virtual content' },
    );
    const attachmentCommand = vscode.commands.registerCommand(
      'workbench.action.chat.attachFile',
      (resource: vscode.Uri, resources: vscode.Uri[]) => {
        assert.equal(resource.toString(), resources[0].toString());
        calls.push(resources.map(uri => uri.toString()));
      },
    );

    try {
      await vscode.window.showTextDocument(virtualUri, { preview: false });
      await vscode.window.showTextDocument(firstUri, { preview: false });
      await vscode.window.showTextDocument(secondUri, { preview: false });
      await vscode.commands.executeCommand('vscode.diff', firstUri, secondUri, 'Chat diff', {
        preview: false,
      });
      const diff = vscode.window.tabGroups.all
        .flatMap(group => group.tabs)
        .find(
          tab =>
            tab.input instanceof vscode.TabInputTextDiff &&
            tab.input.modified.toString() === secondUri.toString(),
        );
      assert.ok(diff);
      const firstTab: Tab = { type: TreeItemType.Tab, id: firstUri.toString(), groupId: null };
      const secondTab: Tab = { type: TreeItemType.Tab, id: secondUri.toString(), groupId: null };
      const diffTab: Tab = { type: TreeItemType.Tab, id: getNormalizedTabId(diff), groupId: null };
      const group: Group = {
        type: TreeItemType.Group,
        id: 'chat-test-group',
        label: 'Chat test',
        colorId: 'blue',
        collapsed: true,
        children: [
          firstTab,
          secondTab,
          diffTab,
          { type: TreeItemType.Tab, id: virtualUri.toString(), groupId: null },
          { type: TreeItemType.Tab, id: 'closed-tab', groupId: null },
        ],
      };

      await vscode.commands.executeCommand('tabsTreeView.addToChat', firstTab);
      await vscode.commands.executeCommand('tabsTreeView.addToChat', group);
      await vscode.commands.executeCommand('tabsTreeView.addToChat', group, [group, firstTab]);
      await vscode.commands.executeCommand('tabsTreeView.addToChat', firstTab, [secondTab]);
      await vscode.commands.executeCommand('tabsTreeView.addToChat', secondTab, [
        secondTab,
        firstTab,
      ]);
      await vscode.commands.executeCommand('tabsTreeView.addToChat', diffTab);
      await vscode.commands.executeCommand('tabsTreeView.addToChat');

      assert.deepStrictEqual(calls, [
        [firstUri.toString()],
        [firstUri.toString(), secondUri.toString()],
        [firstUri.toString(), secondUri.toString()],
        [firstUri.toString()],
        [secondUri.toString(), firstUri.toString()],
        [secondUri.toString()],
      ]);
    } finally {
      attachmentCommand.dispose();
      await closeTabs([...getOpenTabIds()].filter(tabId => !existingIds.has(tabId)));
      contentProvider.dispose();
    }
  });

  test('activates and registers its tab-group commands', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group');

    assert.ok(extension, 'The Tab Group extension should be available to the extension host.');
    await extension.activate();

    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('tabsTreeView.addToChat'));
    assert.ok(commands.includes('tabsTreeView.tab.close'));
    assert.ok(commands.includes('tabsTreeView.tab.removeFromGroup'));
    assert.ok(commands.includes('tabsTreeView.group.ungroup'));
    assert.ok(commands.includes('tabsTreeView.group.rename'));
    assert.ok(commands.includes('tabsTreeView.group.changeColor'));
    assert.ok(commands.includes('tabsTreeView.sortTabsAscending'));
    assert.ok(commands.includes('tabsTreeView.sortTabsDescending'));
    assert.ok(commands.includes('tabsTreeView.group.sortTabsAscending'));
    assert.ok(commands.includes('tabsTreeView.group.sortTabsDescending'));
    assert.ok(commands.includes('tabsTreeView.group.save'));
    assert.ok(commands.includes('tabsTreeView.savedGroup.restore'));
    assert.ok(commands.includes('tabsTreeView.savedGroup.delete'));
    assert.ok(commands.includes('tabsTreeView.savedTab.delete'));
    assert.ok(commands.includes('tabsTreeView.savedGroups.restoreAll'));
    assert.ok(commands.includes('tabsTreeView.savedGroups.deleteAll'));
    assert.ok(commands.includes('tabsTreeView.savedGroups.sortAscending'));
    assert.ok(commands.includes('tabsTreeView.savedGroups.sortDescending'));
    assert.ok(commands.includes('tabsTreeView.savedGroups.collapseAll'));
    assert.ok(commands.includes('tabsTreeView.savedGroups.expandAll'));
    assert.ok(commands.includes('tabsTreeView.enableSortMode'));
    assert.ok(commands.includes('tabsTreeView.viewAsList'));
    assert.ok(commands.includes('tabsTreeView.viewAsTree'));
    assert.ok(commands.includes('tabsTreeView.reset'));

    const contributedCommands = extension.packageJSON.contributes.commands as Array<{
      command: string;
      icon?: string;
      title?: string;
    }>;
    assert.equal(
      contributedCommands.find(command => command.command === 'tabsTreeView.enableSortMode')?.title,
      'Manual Reorder',
    );
    assert.equal(
      contributedCommands.find(command => command.command === 'tabsTreeView.sortTabsAscending')
        ?.icon,
      '$(arrow-up)',
    );
    assert.equal(
      contributedCommands.find(command => command.command === 'tabsTreeView.sortTabsDescending')
        ?.icon,
      '$(arrow-down)',
    );
    assert.equal(
      contributedCommands.find(
        command => command.command === 'tabsTreeView.savedGroups.sortAscending',
      )?.icon,
      '$(arrow-up)',
    );
    assert.equal(
      contributedCommands.find(
        command => command.command === 'tabsTreeView.savedGroups.sortDescending',
      )?.icon,
      '$(arrow-down)',
    );
    assert.equal(
      contributedCommands.find(command => command.command === 'tabsTreeView.viewAsList')?.title,
      'View as List',
    );
    assert.equal(
      contributedCommands.find(command => command.command === 'tabsTreeView.viewAsList')?.icon,
      '$(list-flat)',
    );
    assert.equal(
      contributedCommands.find(command => command.command === 'tabsTreeView.viewAsTree')?.title,
      'View as Tree',
    );
    assert.equal(
      contributedCommands.find(command => command.command === 'tabsTreeView.viewAsTree')?.icon,
      '$(list-tree)',
    );

    const keybindings = extension.packageJSON.contributes.keybindings as Array<{
      command: string;
      key: string;
      mac?: string;
      when?: string;
    }>;
    assert.deepStrictEqual(
      keybindings.filter(binding => binding.command === 'tabsTreeView.tab.close'),
      [
        {
          command: 'tabsTreeView.tab.close',
          key: 'ctrl+backspace',
          mac: 'cmd+backspace',
          when: 'focusedView =~ /^(tabsTreeView|recentTabsTreeView)$/ || (listFocus && view =~ /^(tabsTreeView|recentTabsTreeView)$/)',
        },
        {
          command: 'tabsTreeView.tab.close',
          key: 'ctrl+delete',
          mac: 'cmd+delete',
          when: 'focusedView =~ /^(tabsTreeView|recentTabsTreeView)$/ || (listFocus && view =~ /^(tabsTreeView|recentTabsTreeView)$/)',
        },
      ],
    );

    const contributedViews = extension.packageJSON.contributes.views.tabs as Array<{
      id: string;
      visibility?: string;
    }>;
    assert.ok(
      contributedViews.some(view => view.id === 'recentTabsTreeView'),
      'The Recent Tabs view should be contributed.',
    );
    const savedGroupsView = contributedViews.find(view => view.id === 'savedGroupsTreeView');
    assert.ok(savedGroupsView, 'The Saved Groups view should be contributed.');
    assert.equal(savedGroupsView.visibility, 'collapsed');

    const viewTitleMenus = extension.packageJSON.contributes.menus['view/title'] as Array<{
      command: string;
      when?: string;
      group?: string;
    }>;
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.savedGroups.restoreAll' &&
          menu.when === 'view == savedGroupsTreeView',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.savedGroups.collapseAll' &&
          menu.when === 'view == savedGroupsTreeView && tabGroup.savedGroups:allExpanded',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.savedGroups.expandAll' &&
          menu.when === 'view == savedGroupsTreeView && !tabGroup.savedGroups:allExpanded',
      ),
    );
    assert.equal(
      viewTitleMenus.find(menu => menu.command === 'tabsTreeView.savedGroups.expandAll')?.group,
      'navigation@0',
    );
    assert.equal(
      viewTitleMenus.find(menu => menu.command === 'tabsTreeView.savedGroups.collapseAll')?.group,
      'navigation@0',
    );
    assert.equal(
      viewTitleMenus.find(menu => menu.command === 'tabsTreeView.savedGroups.restoreAll')?.group,
      'navigation@2',
    );
    assert.equal(
      viewTitleMenus.find(menu => menu.command === 'tabsTreeView.savedGroups.deleteAll')?.group,
      'navigation@3',
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.savedGroups.sortAscending' &&
          menu.when === 'view == savedGroupsTreeView && tabGroup.savedGroups.sort:nextAscending',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.savedGroups.sortDescending' &&
          menu.when === 'view == savedGroupsTreeView && !tabGroup.savedGroups.sort:nextAscending',
      ),
    );
    assert.equal(
      viewTitleMenus.find(menu => menu.command === 'tabsTreeView.savedGroups.sortAscending')?.group,
      'navigation@1',
    );
    const itemContextMenus = extension.packageJSON.contributes.menus['view/item/context'] as Array<{
      command: string;
      when?: string;
      group?: string;
    }>;
    assert.ok(
      itemContextMenus.some(
        menu =>
          menu.command === 'tabsTreeView.tab.close' &&
          menu.when ===
            'view =~ /^(tabsTreeView|recentTabsTreeView)$/ && viewItem =~ /^(tab|grouped-tab)$/' &&
          menu.group === 'inline@1',
      ),
    );
    assert.deepStrictEqual(
      itemContextMenus.filter(menu => menu.command === 'tabsTreeView.addToChat'),
      [
        {
          command: 'tabsTreeView.addToChat',
          when: 'view =~ /^(tabsTreeView|recentTabsTreeView)$/ && viewItem =~ /^(tab|grouped-tab|group-sort-ascending|group-sort-descending)$/ && chatIsEnabled',
          group: 'chat@1',
        },
        {
          command: 'tabsTreeView.addToChat',
          when: 'view =~ /^(tabsTreeView|recentTabsTreeView)$/ && viewItem =~ /^(tab|grouped-tab|group-sort-ascending|group-sort-descending)$/ && chatIsEnabled',
          group: 'inline@-1',
        },
        {
          command: 'tabsTreeView.addToChat',
          when: 'view == savedGroupsTreeView && viewItem =~ /^(saved-group|saved-tab)$/ && chatIsEnabled',
          group: 'chat@1',
        },
        {
          command: 'tabsTreeView.addToChat',
          when: 'view == savedGroupsTreeView && viewItem =~ /^(saved-group|saved-tab)$/ && chatIsEnabled',
          group: 'inline@-1',
        },
      ],
    );
    assert.ok(
      itemContextMenus.some(
        menu =>
          menu.command === 'tabsTreeView.group.sortTabsAscending' &&
          menu.when === "view == tabsTreeView && viewItem == 'group-sort-ascending'",
      ),
    );
    assert.ok(
      itemContextMenus.some(
        menu =>
          menu.command === 'tabsTreeView.group.sortTabsDescending' &&
          menu.when === "view == tabsTreeView && viewItem == 'group-sort-descending'",
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.savedGroups.deleteAll' &&
          menu.when === 'view == savedGroupsTreeView && tabGroup.savedGroups:hasGroups',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.reset' &&
          menu.when === 'view =~ /^tabsTreeView/ && tabGroup.groups:hasGroups',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.sortTabsAscending' &&
          menu.when ===
            'view =~ /^tabsTreeView/ && !tabGroup.sortMode:enabled && tabGroup.sort:nextRootAscending',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.sortTabsDescending' &&
          menu.when ===
            'view =~ /^tabsTreeView/ && !tabGroup.sortMode:enabled && !tabGroup.sort:nextRootAscending',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.viewAsList' &&
          menu.when === 'view == tabsTreeView && tabGroup.viewMode == tree' &&
          menu.group === 'navigation@9',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.viewAsTree' &&
          menu.when === 'view == tabsTreeView && tabGroup.viewMode == list' &&
          menu.group === 'navigation@9',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.enableSortMode' &&
          menu.when ===
            'view =~ /^tabsTreeView/ && tabGroup.viewMode == list && !tabGroup.sortMode:enabled',
      ),
    );
    assert.ok(
      viewTitleMenus.some(
        menu =>
          menu.command === 'tabsTreeView.disableSortMode' &&
          menu.when ===
            'view =~ /^tabsTreeView/ && tabGroup.viewMode == list && tabGroup.sortMode:enabled',
      ),
    );
    const commandPaletteMenus = extension.packageJSON.contributes.menus.commandPalette as Array<{
      command: string;
      when?: string;
    }>;
    for (const command of [
      'tabsTreeView.tab.removeFromGroup',
      'tabsTreeView.group.rename',
      'tabsTreeView.group.sortTabsAscending',
      'tabsTreeView.group.sortTabsDescending',
      'tabsTreeView.group.save',
      'tabsTreeView.group.ungroup',
      'tabsTreeView.group.close',
    ]) {
      assert.equal(
        commandPaletteMenus.find(menu => menu.command === command)?.when,
        'false',
        `${command} should only be available from a tree item`,
      );
    }
    assert.ok(
      commandPaletteMenus.some(
        menu =>
          menu.command === 'tabsTreeView.enableSortMode' &&
          menu.when === 'tabGroup.viewMode == list && !tabGroup.sortMode:enabled',
      ),
    );
    assert.ok(
      commandPaletteMenus.some(
        menu =>
          menu.command === 'tabsTreeView.disableSortMode' &&
          menu.when === 'tabGroup.viewMode == list && tabGroup.sortMode:enabled',
      ),
    );
    assert.equal(
      viewTitleMenus.some(menu => menu.command === 'tabsTreeView.savedGroup.restore'),
      false,
    );
  });

  test('ignores a tab close command without a tree item argument', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group');

    assert.ok(extension, 'The Tab Group extension should be available to the extension host.');
    await extension.activate();

    await assert.doesNotReject(async () =>
      vscode.commands.executeCommand('tabsTreeView.tab.close'),
    );
  });

  test('closes all native tabs when the close command receives a live group', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group');
    const firstUri = vscode.Uri.file(
      join(tmpdir(), `tab-group-close-group-first-${Date.now()}.txt`),
    );
    const secondUri = vscode.Uri.file(
      join(tmpdir(), `tab-group-close-group-second-${Date.now()}.txt`),
    );

    assert.ok(extension, 'The Tab Group extension should be available to the extension host.');
    await extension.activate();
    await vscode.workspace.fs.writeFile(firstUri, Buffer.from('first'));
    await vscode.workspace.fs.writeFile(secondUri, Buffer.from('second'));
    await vscode.commands.executeCommand('vscode.open', firstUri, { preview: false });
    await vscode.commands.executeCommand('vscode.open', secondUri, { preview: false });

    const groupId = `tab-group-close-group-${Date.now()}`;
    const group: Group = {
      type: TreeItemType.Group,
      id: groupId,
      colorId: 'charts.green',
      label: 'Close group',
      collapsed: false,
      children: [
        { type: TreeItemType.Tab, groupId, id: firstUri.toString() },
        { type: TreeItemType.Tab, groupId, id: secondUri.toString() },
      ],
    };

    try {
      await vscode.commands.executeCommand('tabsTreeView.tab.close', group);
      assert.equal(getOpenTab(firstUri.toString()), undefined);
      assert.equal(getOpenTab(secondUri.toString()), undefined);
    } finally {
      await closeTabs([firstUri.toString(), secondUri.toString()]);
      await vscode.workspace.fs.delete(firstUri, { useTrash: false });
      await vscode.workspace.fs.delete(secondUri, { useTrash: false });
    }
  });

  test('derives nested folder trees for root and grouped tabs', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group');
    assert.ok(extension, 'The Tab Group extension should be available to the extension host.');
    await extension.activate();

    const directoryName = `.tab-group-tree-${Date.now()}`;
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri;
    assert.ok(workspaceRoot, 'The extension host should have a workspace folder.');
    const directoryUri = vscode.Uri.joinPath(workspaceRoot, directoryName);
    const externalDirectoryUri = vscode.Uri.joinPath(
      vscode.Uri.file(tmpdir()),
      `${directoryName}-external`,
    );
    const firstUri = vscode.Uri.joinPath(directoryUri, 'src', 'providers', 'TreeView.ts');
    const groupedUri = vscode.Uri.joinPath(directoryUri, 'src', 'providers', 'TreeDataProvider.ts');
    const externalUri = vscode.Uri.joinPath(externalDirectoryUri, 'init.sh');
    const firstTab: Tab = { type: TreeItemType.Tab, groupId: null, id: firstUri.toString() };
    const externalTab: Tab = {
      type: TreeItemType.Tab,
      groupId: null,
      id: externalUri.toString(),
    };
    const groupId = `${directoryName}-group`;
    const groupedTab: Tab = { type: TreeItemType.Tab, groupId, id: groupedUri.toString() };
    const group: Group = {
      type: TreeItemType.Group,
      id: groupId,
      colorId: 'charts.green',
      label: 'Grouped files',
      children: [groupedTab],
      collapsed: false,
    };
    const treeDataProvider = new TreeDataProvider();

    await vscode.workspace.fs.createDirectory(
      vscode.Uri.joinPath(directoryUri, 'src', 'providers'),
    );
    await vscode.workspace.fs.createDirectory(externalDirectoryUri);

    await Promise.all(
      [firstUri, groupedUri, externalUri].map(uri =>
        vscode.workspace.fs.writeFile(uri, Buffer.from(uri.fsPath)),
      ),
    );

    try {
      await Promise.all(
        [firstUri, groupedUri, externalUri].map(uri =>
          vscode.commands.executeCommand('vscode.open', uri, { preview: false }),
        ),
      );

      treeDataProvider.setState([firstTab, externalTab, group]);
      treeDataProvider.setViewMode('tree');

      const rootItems = treeDataProvider.getChildren();
      assert.ok(rootItems);
      assert.equal(rootItems.length, 3);
      assert.equal(isFolder(rootItems[0]), true);
      assert.equal(rootItems[1], externalTab);
      assert.equal(rootItems[2], group);

      const rootDirectory = rootItems[0] as Folder;
      const rootSource = rootDirectory.children[0] as Folder;
      const rootProviders = rootSource.children[0] as Folder;
      assert.equal(rootDirectory.label, directoryName);
      assert.equal(rootSource.label, 'src');
      assert.equal(rootProviders.label, 'providers');
      assert.equal(rootProviders.children[0], firstTab);
      const firstParent = treeDataProvider.getParent(firstTab);
      assert.ok(firstParent && isFolder(firstParent));
      assert.equal(firstParent.id, rootProviders.id);
      const rootParent = treeDataProvider.getParent(rootProviders);
      assert.ok(rootParent && isFolder(rootParent));
      assert.equal(rootParent.id, rootSource.id);
      assert.equal(treeDataProvider.getParent(externalTab), undefined);
      assert.equal(treeDataProvider.getTreeItem(externalTab).tooltip, externalUri.fsPath);

      const groupItems = treeDataProvider.getChildren(group);
      assert.ok(groupItems);
      assert.equal(groupItems.length, 1);
      const groupDirectory = groupItems[0] as Folder;
      const groupSource = groupDirectory.children[0] as Folder;
      const groupProviders = groupSource.children[0] as Folder;
      assert.equal(groupDirectory.label, directoryName);
      assert.equal(groupSource.label, 'src');
      assert.equal(groupDirectory.groupId, group.id);
      assert.equal(groupProviders.children[0], groupedTab);
      const groupedParent = treeDataProvider.getParent(groupedTab);
      assert.ok(groupedParent && isFolder(groupedParent));
      assert.equal(groupedParent.id, groupProviders.id);

      assert.ok(treeDataProvider.getExpandableItems().length >= 6);
      treeDataProvider.toggleSortMode(true);
      assert.equal(treeDataProvider.isSortMode(), false);

      await vscode.commands.executeCommand('tabsTreeView.viewAsList');
      assert.equal(getContext(ContextKeys.ViewMode), 'list');
      await vscode.commands.executeCommand('tabsTreeView.viewAsTree');
      assert.equal(getContext(ContextKeys.ViewMode), 'tree');
      await vscode.commands.executeCommand('tabsTreeView.enableSortMode');
      assert.equal(getContext(ContextKeys.SortMode), false);
    } finally {
      await vscode.commands.executeCommand('tabsTreeView.viewAsList');
      treeDataProvider.dispose();
      await closeTabs([firstTab.id, externalTab.id, groupedTab.id]);
      await vscode.workspace.fs.delete(directoryUri, { useTrash: false, recursive: true });
      await vscode.workspace.fs.delete(externalDirectoryUri, { useTrash: false, recursive: true });
    }
  });

  test('shows the shortest distinguishing directories for duplicate filenames', async () => {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri;
    assert.ok(workspaceRoot, 'The extension host should have a workspace folder.');
    const directoryUri = vscode.Uri.joinPath(
      workspaceRoot,
      `.tab-group-duplicate-names-${Date.now()}`,
    );
    const firstUri = vscode.Uri.joinPath(directoryUri, 'feature', 'src', 'index.ts');
    const secondUri = vscode.Uri.joinPath(directoryUri, 'shared', 'src', 'index.ts');
    const firstTab: Tab = { type: TreeItemType.Tab, groupId: null, id: firstUri.toString() };
    const secondTab: Tab = { type: TreeItemType.Tab, groupId: null, id: secondUri.toString() };
    const treeDataProvider = new TreeDataProvider();

    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(directoryUri, 'feature', 'src'));
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(directoryUri, 'shared', 'src'));
    await vscode.workspace.fs.writeFile(firstUri, Buffer.from(firstUri.fsPath));
    await vscode.workspace.fs.writeFile(secondUri, Buffer.from(secondUri.fsPath));

    try {
      await vscode.commands.executeCommand('vscode.open', firstUri, { preview: false });
      await vscode.commands.executeCommand('vscode.open', secondUri, { preview: false });
      treeDataProvider.setState([firstTab, secondTab]);

      assert.equal(treeDataProvider.getTreeItem(firstTab).description, 'feature/src');
      assert.equal(treeDataProvider.getTreeItem(secondTab).description, 'shared/src');
    } finally {
      treeDataProvider.dispose();
      await closeTabs([firstUri.toString(), secondUri.toString()]);
      await vscode.workspace.fs.delete(directoryUri, { recursive: true, useTrash: false });
    }
  });

  test('keeps root and group URI sort directions independent', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group');
    const firstGroup: Group = {
      type: TreeItemType.Group,
      id: 'first-group',
      colorId: 'charts.green',
      label: 'First group',
      children: [{ type: TreeItemType.Tab, groupId: 'first-group', id: 'first-group-tab' }],
      collapsed: false,
    };
    const secondGroup: Group = {
      type: TreeItemType.Group,
      id: 'second-group',
      colorId: 'charts.blue',
      label: 'Second group',
      children: [{ type: TreeItemType.Tab, groupId: 'second-group', id: 'second-group-tab' }],
      collapsed: false,
    };
    const treeDataProvider = new TreeDataProvider();

    assert.ok(extension, 'The Tab Group extension should be available to the extension host.');
    await extension.activate();

    treeDataProvider.setState([firstGroup, secondGroup]);
    assert.equal(getContext(ContextKeys.NextRootSortAscending), true);
    assert.equal(treeDataProvider.getTreeItem(firstGroup).contextValue, 'group-sort-ascending');
    assert.equal(treeDataProvider.getTreeItem(secondGroup).contextValue, 'group-sort-ascending');

    treeDataProvider.sortTabs('ascending', firstGroup);
    assert.equal(getContext(ContextKeys.NextRootSortAscending), true);
    assert.equal(treeDataProvider.getTreeItem(firstGroup).contextValue, 'group-sort-descending');
    assert.equal(treeDataProvider.getTreeItem(secondGroup).contextValue, 'group-sort-ascending');

    treeDataProvider.sortTabs('ascending', secondGroup);
    treeDataProvider.sortTabs('descending', firstGroup);
    assert.equal(treeDataProvider.getTreeItem(firstGroup).contextValue, 'group-sort-ascending');
    assert.equal(treeDataProvider.getTreeItem(secondGroup).contextValue, 'group-sort-descending');

    treeDataProvider.sortTabs('ascending');
    assert.equal(getContext(ContextKeys.NextRootSortAscending), true);
    assert.equal(treeDataProvider.getTreeItem(firstGroup).contextValue, 'group-sort-descending');
    assert.equal(treeDataProvider.getTreeItem(secondGroup).contextValue, 'group-sort-descending');

    await vscode.commands.executeCommand('tabsTreeView.sortTabsDescending');
    assert.equal(getContext(ContextKeys.NextRootSortAscending), true);
    await vscode.commands.executeCommand('tabsTreeView.sortTabsAscending', firstGroup);
    assert.equal(getContext(ContextKeys.NextRootSortAscending), false);
    await vscode.commands.executeCommand('tabsTreeView.group.sortTabsAscending', firstGroup);
    assert.equal(getContext(ContextKeys.NextRootSortAscending), false);
    await vscode.commands.executeCommand('tabsTreeView.sortTabsDescending', firstGroup);
    assert.equal(getContext(ContextKeys.NextRootSortAscending), true);

    const folder: Folder = {
      type: TreeItemType.Folder,
      id: 'folder:root',
      label: 'root',
      groupId: null,
      children: [],
    };
    await vscode.commands.executeCommand('tabsTreeView.sortTabsAscending', folder);
    assert.equal(getContext(ContextKeys.NextRootSortAscending), false);

    treeDataProvider.dispose();
  });

  test('refreshes a group sort icon when its tabs are already sorted', async () => {
    const uri = vscode.Uri.file(join(tmpdir(), `tab-group-sort-noop-${Date.now()}.txt`));
    const groupId = `tab-group-sort-noop-${Date.now()}`;
    const group: Group = {
      type: TreeItemType.Group,
      id: groupId,
      colorId: 'charts.green',
      label: 'Group',
      children: [{ type: TreeItemType.Tab, groupId, id: uri.toString() }],
      collapsed: false,
    };
    const treeDataProvider = new TreeDataProvider();
    let refreshes = 0;

    await vscode.workspace.fs.writeFile(uri, Buffer.from(uri.fsPath));
    await vscode.commands.executeCommand('vscode.open', uri, { preview: false });

    try {
      treeDataProvider.setState([group]);
      treeDataProvider.onDidChangeTreeData(() => refreshes++);

      assert.equal(treeDataProvider.sortTabs('ascending', group), false);
      assert.equal(treeDataProvider.getTreeItem(group).contextValue, 'group-sort-descending');
      assert.equal(refreshes, 1);

      assert.equal(treeDataProvider.sortTabs('descending', group), false);
      assert.equal(treeDataProvider.getTreeItem(group).contextValue, 'group-sort-ascending');
      assert.equal(refreshes, 2);
    } finally {
      treeDataProvider.dispose();
      await closeTabs([uri.toString()]);
      await vscode.workspace.fs.delete(uri, { useTrash: false });
    }
  });

  test('maps the active grouped tab when an inactive changed tab appears first', async () => {
    const prefix = `tab-group-active-selection-${Date.now()}`;
    const firstUri = vscode.Uri.file(join(tmpdir(), `${prefix}-first.txt`));
    const secondUri = vscode.Uri.file(join(tmpdir(), `${prefix}-second.txt`));
    const groupId = `${prefix}-group`;
    const firstTab: Tab = { type: TreeItemType.Tab, groupId, id: firstUri.toString() };
    const secondTab: Tab = { type: TreeItemType.Tab, groupId, id: secondUri.toString() };
    const group: Group = {
      type: TreeItemType.Group,
      id: groupId,
      colorId: 'charts.green',
      label: 'Grouped files',
      children: [firstTab, secondTab],
      collapsed: true,
    };
    const treeDataProvider = new TreeDataProvider();

    await Promise.all(
      [firstUri, secondUri].map(uri => vscode.workspace.fs.writeFile(uri, Buffer.from(uri.fsPath))),
    );

    try {
      await vscode.commands.executeCommand('vscode.open', firstUri, { preview: false });
      const firstNativeTab = getOpenTab(firstTab.id);
      assert.ok(firstNativeTab, 'The first editor tab should be open.');

      await vscode.commands.executeCommand('vscode.open', secondUri, { preview: false });
      const secondNativeTab = getOpenTab(secondTab.id);
      assert.ok(secondNativeTab, 'The second editor tab should be open.');
      assert.equal(firstNativeTab.isActive, false);
      assert.equal(secondNativeTab.isActive, true);

      treeDataProvider.setState([group]);
      const activeNativeTab = findActiveItem([firstNativeTab, secondNativeTab]);

      assert.ok(activeNativeTab, 'One of the changed editor tabs should be active.');
      assert.equal(activeNativeTab, secondNativeTab);
      assert.equal(treeDataProvider.getTab(activeNativeTab), secondTab);
      assert.equal(treeDataProvider.getGroup(secondTab.groupId), group);
      assert.equal(treeDataProvider.getGroup(secondTab.groupId)?.collapsed, true);
    } finally {
      treeDataProvider.dispose();
      await closeTabs([firstTab.id, secondTab.id]);
      await Promise.all(
        [firstUri, secondUri].map(uri => vscode.workspace.fs.delete(uri, { useTrash: false })),
      );
    }
  });

  test('recognizes notebook editor tabs', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group');

    assert.ok(extension, 'The Tab Group extension should be available to the extension host.');
    await extension.activate();

    const notebookType = 'jupyter-notebook';
    const notebookUri = vscode.Uri.file('/workspace/example.ipynb');
    const notebookTab = {
      input: new vscode.TabInputNotebook(notebookUri, notebookType),
    } as vscode.Tab;

    assert.equal(
      getNormalizedTabId(notebookTab),
      JSON.stringify({ uri: notebookUri.toString(), notebookType }),
    );
  });

  test('keeps custom and notebook tabs with different full URIs distinct', () => {
    const firstUri = vscode.Uri.from({
      scheme: 'vscode-remote',
      authority: 'ssh-remote+first',
      path: '/workspace/example',
      query: 'version=1',
      fragment: 'first',
    });
    const secondUri = vscode.Uri.from({
      scheme: 'vscode-remote',
      authority: 'ssh-remote+second',
      path: '/workspace/example',
      query: 'version=2',
      fragment: 'second',
    });
    const firstCustomTab = {
      input: new vscode.TabInputCustom(firstUri, 'example.custom'),
    } as vscode.Tab;
    const secondCustomTab = {
      input: new vscode.TabInputCustom(secondUri, 'example.custom'),
    } as vscode.Tab;
    const firstNotebookTab = {
      input: new vscode.TabInputNotebook(firstUri, 'jupyter-notebook'),
    } as vscode.Tab;
    const secondNotebookTab = {
      input: new vscode.TabInputNotebook(secondUri, 'jupyter-notebook'),
    } as vscode.Tab;

    assert.notEqual(getNormalizedTabId(firstCustomTab), getNormalizedTabId(secondCustomTab));
    assert.notEqual(getNormalizedTabId(firstNotebookTab), getNormalizedTabId(secondNotebookTab));
  });

  test('matches legacy custom and notebook tab IDs during state restoration', () => {
    const uri = vscode.Uri.from({
      scheme: 'vscode-remote',
      authority: 'ssh-remote+workspace',
      path: '/workspace/example',
      query: 'version=1',
      fragment: 'first',
    });
    const customTab = {
      input: new vscode.TabInputCustom(uri, 'example.custom'),
    } as vscode.Tab;
    const notebookTab = {
      input: new vscode.TabInputNotebook(uri, 'jupyter-notebook'),
    } as vscode.Tab;

    assert.ok(
      matchesTabId(customTab, JSON.stringify({ uri: uri.path, viewType: 'example.custom' })),
    );
    assert.ok(
      matchesTabId(
        notebookTab,
        JSON.stringify({ uri: uri.path, notebookType: 'jupyter-notebook' }),
      ),
    );
  });

  test('uses one drag payload contract for both tab views', () => {
    const treeDataProvider = new TreeDataProvider();
    const recentTabsTreeDataProvider = new RecentTabsTreeDataProvider(
      treeDataProvider,
      new RecentTabs(),
    );

    assert.deepStrictEqual(treeDataProvider.dragMimeTypes, [TabDropMimeType]);
    assert.deepStrictEqual(treeDataProvider.dropMimeTypes, [
      TabDropMimeType,
      RecentTabsTreeMimeType,
    ]);
    assert.deepStrictEqual(recentTabsTreeDataProvider.dragMimeTypes, [TabDropMimeType]);
    assert.deepStrictEqual(recentTabsTreeDataProvider.dropMimeTypes, []);

    recentTabsTreeDataProvider.dispose();
    treeDataProvider.dispose();
  });

  test('shows saved groups with restore and delete actions', () => {
    const savedGroup: SavedGroup = {
      id: 'saved-group',
      name: 'Saved group',
      groupLabel: 'Live group',
      colorId: 'charts.green',
      collapsed: false,
      tabs: [
        {
          kind: 'text',
          id: 'event-publisher-role',
          uri: 'file:///workspace/event-publisher-role/app.py',
        },
        {
          kind: 'text',
          id: 'cleanup-workflow',
          uri: 'file:///workspace/cleanup-workflow/app.py',
        },
      ],
    };
    const workspaceState = {
      get: () => ({ version: 1, groups: [savedGroup] }),
    } as unknown as vscode.Memento;
    const provider = new SavedGroupsTreeDataProvider(new SavedGroupsStore(workspaceState));
    let refreshed = false;
    provider.onDidChangeTreeData(() => (refreshed = true));

    assert.deepStrictEqual(provider.getChildren(), [savedGroup]);
    const treeItem = provider.getTreeItem(savedGroup);
    assert.equal(treeItem.contextValue, 'saved-group');
    assert.equal(treeItem.id, 'saved-group:saved-group');
    assert.equal(treeItem.description, '2 tabs');
    assert.equal(treeItem.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    assert.equal(treeItem.command, undefined);

    const savedTabs = provider.getChildren(savedGroup);
    assert.equal(savedTabs.length, 2);
    assert.equal(provider.getParent(savedGroup), undefined);
    assert.equal(provider.getParent(savedTabs[0]), savedGroup);
    const firstSavedTabTreeItem = provider.getTreeItem(savedTabs[0]);
    assert.equal(firstSavedTabTreeItem.contextValue, 'saved-tab');
    assert.equal(firstSavedTabTreeItem.id, 'saved-tab:saved-group:event-publisher-role');
    assert.equal(firstSavedTabTreeItem.label, 'app.py');
    assert.equal(firstSavedTabTreeItem.description, 'event-publisher-role');
    const secondSavedTabTreeItem = provider.getTreeItem(savedTabs[1]);
    assert.equal(secondSavedTabTreeItem.description, 'cleanup-workflow');

    provider.refresh();
    assert.equal(refreshed, true);
    provider.dispose();
  });

  test('accepts a Recent Tabs drag payload in the main tree', async () => {
    const treeDataProvider = new TreeDataProvider();
    const recentTabsTreeDataProvider = new RecentTabsTreeDataProvider(
      treeDataProvider,
      new RecentTabs(),
    );
    const target: Tab = { type: TreeItemType.Tab, groupId: null, id: 'target' };
    const source: Tab = { type: TreeItemType.Tab, groupId: null, id: 'source' };
    const cancellation = new vscode.CancellationTokenSource();

    treeDataProvider.setState([target, source]);
    const dataTransfer = new vscode.DataTransfer();
    await recentTabsTreeDataProvider.handleDrag([source], dataTransfer, cancellation.token);
    await treeDataProvider.handleDrop(target, dataTransfer, cancellation.token);

    const state = treeDataProvider.getState();
    assert.equal(state.length, 1);
    assert.equal(isGroup(state[0]), true);
    assert.deepStrictEqual((state[0] as Group).children, [target, source]);

    cancellation.dispose();
    recentTabsTreeDataProvider.dispose();
    treeDataProvider.dispose();
  });

  test('does not change group membership while sorting', async () => {
    const treeDataProvider = new TreeDataProvider();
    const rootTab: Tab = { type: TreeItemType.Tab, groupId: null, id: 'root' };
    const group: Group = {
      type: TreeItemType.Group,
      id: 'group',
      colorId: 'charts.green',
      label: 'Group',
      children: [],
      collapsed: false,
    };
    const groupedTab: Tab = { type: TreeItemType.Tab, groupId: group.id, id: 'grouped' };
    group.children = [groupedTab];
    const cancellation = new vscode.CancellationTokenSource();
    const dataTransfer = new vscode.DataTransfer();

    treeDataProvider.setState([rootTab, group]);
    treeDataProvider.toggleSortMode(true);
    await treeDataProvider.handleDrag([rootTab], dataTransfer, cancellation.token);
    await treeDataProvider.handleDrop(groupedTab, dataTransfer, cancellation.token);

    assert.deepStrictEqual(treeDataProvider.getState(), [rootTab, group]);
    assert.deepStrictEqual(group.children, [groupedTab]);

    cancellation.dispose();
    treeDataProvider.dispose();
  });

  test('sorts root tabs and group children by URI without moving groups', async () => {
    const prefix = `tab-group-sort-${Date.now()}`;
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri;
    assert.ok(workspaceRoot, 'The extension host should have a workspace folder.');
    const directoryUri = vscode.Uri.joinPath(workspaceRoot, prefix);
    const alphaUri = vscode.Uri.joinPath(directoryUri, 'alpha.txt');
    const bravoUri = vscode.Uri.joinPath(directoryUri, 'bravo.txt');
    const deltaUri = vscode.Uri.joinPath(directoryUri, 'delta.txt');
    const zuluUri = vscode.Uri.joinPath(directoryUri, 'zulu.txt');
    const rootZuluTab: Tab = { type: TreeItemType.Tab, groupId: null, id: zuluUri.toString() };
    const rootAlphaTab: Tab = { type: TreeItemType.Tab, groupId: null, id: alphaUri.toString() };
    const group: Group = {
      type: TreeItemType.Group,
      id: `${prefix}-group`,
      colorId: 'charts.green',
      label: 'Group',
      children: [],
      collapsed: false,
    };
    const groupedDeltaTab: Tab = {
      type: TreeItemType.Tab,
      groupId: group.id,
      id: deltaUri.toString(),
    };
    const groupedBravoTab: Tab = {
      type: TreeItemType.Tab,
      groupId: group.id,
      id: bravoUri.toString(),
    };
    group.children = [groupedDeltaTab, groupedBravoTab];
    const treeDataProvider = new TreeDataProvider();

    await vscode.workspace.fs.createDirectory(directoryUri);
    await Promise.all(
      [alphaUri, bravoUri, deltaUri, zuluUri].map(uri =>
        vscode.workspace.fs.writeFile(uri, Buffer.from(uri.fsPath)),
      ),
    );

    try {
      for (const uri of [alphaUri, bravoUri, deltaUri, zuluUri]) {
        await vscode.commands.executeCommand('vscode.open', uri, { preview: false });
      }

      treeDataProvider.setState([rootZuluTab, group, rootAlphaTab]);
      treeDataProvider.setViewMode('tree');
      const initialRootItems = treeDataProvider.getChildren();
      assert.ok(initialRootItems);
      assert.equal(isFolder(initialRootItems[0]), true);
      const initialRootFolder = initialRootItems[0] as Folder;
      assert.deepStrictEqual(initialRootFolder.children, [rootZuluTab, rootAlphaTab]);

      assert.equal(treeDataProvider.sortTabs('ascending'), true);
      assert.deepStrictEqual(treeDataProvider.getState(), [rootAlphaTab, group, rootZuluTab]);
      assert.deepStrictEqual(group.children, [groupedBravoTab, groupedDeltaTab]);
      const ascendingRootItems = treeDataProvider.getChildren();
      assert.ok(ascendingRootItems);
      assert.equal(isFolder(ascendingRootItems[0]), true);
      assert.deepStrictEqual((ascendingRootItems[0] as Folder).children, [
        rootAlphaTab,
        rootZuluTab,
      ]);
      assert.deepStrictEqual(treeDataProvider.getChildren(initialRootFolder), [
        rootAlphaTab,
        rootZuluTab,
      ]);
      const ascendingGroupItems = treeDataProvider.getChildren(group);
      assert.ok(ascendingGroupItems);
      assert.equal(isFolder(ascendingGroupItems[0]), true);
      assert.deepStrictEqual((ascendingGroupItems[0] as Folder).children, [
        groupedBravoTab,
        groupedDeltaTab,
      ]);

      assert.equal(treeDataProvider.sortTabs('descending'), true);
      assert.deepStrictEqual(treeDataProvider.getState(), [rootZuluTab, group, rootAlphaTab]);
      assert.deepStrictEqual(group.children, [groupedDeltaTab, groupedBravoTab]);
      const descendingRootItems = treeDataProvider.getChildren();
      assert.ok(descendingRootItems);
      assert.equal(isFolder(descendingRootItems[0]), true);
      assert.deepStrictEqual((descendingRootItems[0] as Folder).children, [
        rootZuluTab,
        rootAlphaTab,
      ]);
      const descendingGroupItems = treeDataProvider.getChildren(group);
      assert.ok(descendingGroupItems);
      assert.equal(isFolder(descendingGroupItems[0]), true);
      assert.deepStrictEqual((descendingGroupItems[0] as Folder).children, [
        groupedDeltaTab,
        groupedBravoTab,
      ]);

      assert.equal(treeDataProvider.sortTabs('ascending', group), true);
      assert.deepStrictEqual(treeDataProvider.getState(), [rootZuluTab, group, rootAlphaTab]);
      assert.deepStrictEqual(group.children, [groupedBravoTab, groupedDeltaTab]);
    } finally {
      treeDataProvider.dispose();
      await closeTabs([rootAlphaTab.id, groupedBravoTab.id, groupedDeltaTab.id, rootZuluTab.id]);
      await vscode.workspace.fs.delete(directoryUri, { useTrash: false, recursive: true });
    }
  });

  test('sorts root groups by name in both directions without moving root tabs', () => {
    const firstRootTab: Tab = { type: TreeItemType.Tab, groupId: null, id: 'first-root' };
    const secondRootTab: Tab = { type: TreeItemType.Tab, groupId: null, id: 'second-root' };
    const zuluGroup: Group = {
      type: TreeItemType.Group,
      id: 'zulu-group',
      colorId: 'charts.green',
      label: 'Zulu',
      children: [],
      collapsed: false,
    };
    const alphaGroup: Group = {
      type: TreeItemType.Group,
      id: 'alpha-group',
      colorId: 'charts.blue',
      label: 'Alpha',
      children: [],
      collapsed: false,
    };
    const treeDataProvider = new TreeDataProvider();

    zuluGroup.children = [
      { type: TreeItemType.Tab, groupId: zuluGroup.id, id: 'zulu-group-child' },
    ];
    alphaGroup.children = [
      { type: TreeItemType.Tab, groupId: alphaGroup.id, id: 'alpha-group-child' },
    ];

    treeDataProvider.setState([firstRootTab, zuluGroup, secondRootTab, alphaGroup]);

    assert.equal(treeDataProvider.sortTabs('ascending'), true);
    assert.deepStrictEqual(treeDataProvider.getState(), [
      firstRootTab,
      alphaGroup,
      secondRootTab,
      zuluGroup,
    ]);
    assert.deepStrictEqual(zuluGroup.children, [
      { type: TreeItemType.Tab, groupId: zuluGroup.id, id: 'zulu-group-child' },
    ]);
    assert.deepStrictEqual(alphaGroup.children, [
      { type: TreeItemType.Tab, groupId: alphaGroup.id, id: 'alpha-group-child' },
    ]);

    assert.equal(treeDataProvider.sortTabs('descending'), true);
    assert.deepStrictEqual(treeDataProvider.getState(), [
      firstRootTab,
      zuluGroup,
      secondRootTab,
      alphaGroup,
    ]);

    treeDataProvider.dispose();
  });

  test('sorts unnamed groups by their visible color label', () => {
    const yellowGroup: Group = {
      type: TreeItemType.Group,
      id: 'yellow-group',
      colorId: 'charts.yellow',
      label: 'b',
      children: [{ type: TreeItemType.Tab, groupId: 'yellow-group', id: 'yellow-tab' }],
      collapsed: false,
    };
    const greenGroup: Group = {
      type: TreeItemType.Group,
      id: 'green-group',
      colorId: 'charts.green',
      label: 'aa',
      children: [{ type: TreeItemType.Tab, groupId: 'green-group', id: 'green-tab' }],
      collapsed: false,
    };
    const blueGroup: Group = {
      type: TreeItemType.Group,
      id: 'blue-group',
      colorId: 'charts.blue',
      label: '',
      children: [{ type: TreeItemType.Tab, groupId: 'blue-group', id: 'blue-tab' }],
      collapsed: false,
    };
    const treeDataProvider = new TreeDataProvider();

    treeDataProvider.setState([yellowGroup, greenGroup, blueGroup]);

    assert.equal(treeDataProvider.sortTabs('ascending'), true);
    assert.deepStrictEqual(treeDataProvider.getState(), [greenGroup, yellowGroup, blueGroup]);

    assert.equal(treeDataProvider.sortTabs('descending'), true);
    assert.deepStrictEqual(treeDataProvider.getState(), [blueGroup, yellowGroup, greenGroup]);

    treeDataProvider.dispose();
  });

  test('recognizes notebook diff editor tabs', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group');

    assert.ok(extension, 'The Tab Group extension should be available to the extension host.');
    await extension.activate();

    const notebookType = 'jupyter-notebook';
    const original = vscode.Uri.file('/workspace/original.ipynb');
    const modified = vscode.Uri.file('/workspace/modified.ipynb');
    const notebookDiffTab = {
      input: new vscode.TabInputNotebookDiff(original, modified, notebookType),
    } as vscode.Tab;
    const normalizeUri = (uri: vscode.Uri) => ({
      scheme: uri.scheme,
      authority: uri.authority,
      path: uri.path,
      query: uri.query,
      fragment: uri.fragment,
    });

    assert.equal(
      getNormalizedTabId(notebookDiffTab),
      JSON.stringify({
        original: normalizeUri(original),
        modified: normalizeUri(modified),
        notebookType,
      }),
    );
  });

  test('creates saved descriptors for supported editor tabs', () => {
    const textUri = vscode.Uri.file('/workspace/example.ts');
    const originalTextUri = vscode.Uri.file('/workspace/original.ts');
    const modifiedTextUri = vscode.Uri.file('/workspace/modified.ts');
    const customUri = vscode.Uri.file('/workspace/example.custom');
    const notebookUri = vscode.Uri.file('/workspace/example.ipynb');
    const originalNotebookUri = vscode.Uri.file('/workspace/original.ipynb');
    const modifiedNotebookUri = vscode.Uri.file('/workspace/modified.ipynb');

    const tabs = [
      { input: new vscode.TabInputText(textUri) },
      {
        input: new vscode.TabInputTextDiff(originalTextUri, modifiedTextUri),
        label: 'Compare text',
      },
      { input: new vscode.TabInputCustom(customUri, 'example.custom') },
      { input: new vscode.TabInputNotebook(notebookUri, 'jupyter-notebook') },
      {
        input: new vscode.TabInputNotebookDiff(
          originalNotebookUri,
          modifiedNotebookUri,
          'jupyter-notebook',
        ),
        label: 'Compare notebooks',
      },
    ] as vscode.Tab[];

    assert.deepStrictEqual(tabs.map(toSavedTab), [
      { kind: 'text', id: textUri.toString(), uri: textUri.toString() },
      {
        kind: 'textDiff',
        id: getNormalizedTabId(tabs[1]),
        originalUri: originalTextUri.toString(),
        modifiedUri: modifiedTextUri.toString(),
        label: 'Compare text',
      },
      {
        kind: 'custom',
        id: getNormalizedTabId(tabs[2]),
        uri: customUri.toString(),
        viewType: 'example.custom',
      },
      {
        kind: 'notebook',
        id: getNormalizedTabId(tabs[3]),
        uri: notebookUri.toString(),
        notebookType: 'jupyter-notebook',
      },
      {
        kind: 'notebookDiff',
        id: getNormalizedTabId(tabs[4]),
        originalUri: originalNotebookUri.toString(),
        modifiedUri: modifiedNotebookUri.toString(),
        notebookType: 'jupyter-notebook',
        label: 'Compare notebooks',
      },
    ]);
  });

  test('decorates dirty and pinned resource-backed tabs from native tab state', () => {
    const uri = vscode.Uri.file('/workspace/dirty.txt');
    const tabs = [
      { input: new vscode.TabInputText(uri), label: 'Text' },
      { input: new vscode.TabInputTextDiff(uri, uri), label: 'Text Diff' },
      { input: new vscode.TabInputCustom(uri, 'example.custom'), label: 'Custom' },
      { input: new vscode.TabInputNotebook(uri, 'jupyter-notebook'), label: 'Notebook' },
      {
        input: new vscode.TabInputNotebookDiff(uri, uri, 'jupyter-notebook'),
        label: 'Notebook Diff',
      },
    ].map(tab => ({ ...tab, isDirty: true }) as vscode.Tab);

    for (const tab of tabs) {
      const treeItem = getHandler(tab)?.createTreeItem(tab);
      assert.ok(treeItem);
      assert.match(String(treeItem.label), /^⏺ /);
      assert.equal(treeItem.iconPath, undefined);
    }

    const textHandler = getHandler(tabs[0]);
    assert.ok(textHandler);
    const cleanTab = { ...tabs[0], isDirty: false } as vscode.Tab;
    const pinnedTab = { ...tabs[0], isDirty: false, isPinned: true } as vscode.Tab;
    const dirtyPinnedTab = { ...tabs[0], isPinned: true } as vscode.Tab;
    const cleanTreeItem = textHandler.createTreeItem(cleanTab);
    const pinnedTreeItem = textHandler.createTreeItem(pinnedTab);

    assert.equal(cleanTreeItem.label, 'Text');
    assert.equal(cleanTreeItem.iconPath, undefined);
    assert.match(String(pinnedTreeItem.label), /^📌︎ /);
    assert.equal(pinnedTreeItem.iconPath, undefined);
    const dirtyPinnedTreeItem = textHandler.createTreeItem(dirtyPinnedTab);
    assert.match(String(dirtyPinnedTreeItem.label), /^📌︎⏺ /);
    assert.equal(dirtyPinnedTreeItem.iconPath, undefined);

    const richLabel = { label: 'Text', highlights: [[0, 4] as [number, number]] };
    const richLabelTreeItem = new vscode.TreeItem(richLabel);
    setTabDecoration(richLabelTreeItem, tabs[0]);
    assert.deepStrictEqual(richLabelTreeItem.label, {
      label: '⏺ Text',
      highlights: [[2, 6]],
    });
    assert.deepStrictEqual(richLabel, { label: 'Text', highlights: [[0, 4]] });
  });

  test('saves restorable tabs while skipping live-only system tabs', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group');
    const testId = `${Date.now()}-${process.pid}`;
    const uri = vscode.Uri.file(join(tmpdir(), `tab-group-save-system-tab-${testId}.txt`));
    const groupId = `tab-group-save-system-tab-${testId}`;

    assert.ok(extension, 'The Tab Group extension should be available to the extension host.');
    await extension.activate();
    assert.equal(getContext(ContextKeys.HasSavedGroups), false);
    await vscode.workspace.fs.writeFile(uri, Buffer.from('saved group test'));
    await vscode.commands.executeCommand('vscode.open', uri, { preview: false });
    await vscode.commands.executeCommand('workbench.action.openSettings');
    const systemTab = vscode.window.tabGroups.all
      .flatMap(tabGroup => tabGroup.tabs)
      .find(tab => tab.label === 'Settings');
    assert.ok(systemTab, 'Opening Settings should create a system tab.');

    const group: Group = {
      type: TreeItemType.Group,
      id: groupId,
      colorId: 'charts.green',
      label: 'Mixed saved group',
      children: [
        { type: TreeItemType.Tab, groupId, id: uri.toString() },
        { type: TreeItemType.Tab, groupId, id: getNormalizedTabId(systemTab) },
      ],
      collapsed: false,
    };

    try {
      assert.ok(
        getNativeTabs(group.children[1]).includes(systemTab),
        'The grouped system tab should resolve to its open native tab.',
      );
      await vscode.commands.executeCommand('tabsTreeView.group.save', group);

      assert.equal(getContext(ContextKeys.HasSavedGroups), true);
    } finally {
      await closeTabs([uri.toString(), systemTab ? getNormalizedTabId(systemTab) : '']);
      await vscode.workspace.fs.delete(uri, { useTrash: false });
    }
  });

  test('omits an uninformative description for a same-path text diff', () => {
    const uri = vscode.Uri.file('/workspace/same.txt');
    const tab = {
      input: new vscode.TabInputTextDiff(uri, uri),
      label: 'Text Diff',
    } as vscode.Tab;

    const treeItem = getHandler(tab)?.createTreeItem(tab);

    assert.ok(treeItem);
    assert.equal(treeItem.description, undefined);
  });

  test('keeps live-only tabs in an existing group when restoring saved tabs', () => {
    const groupId = `tab-group-restore-system-tab-${Date.now()}`;
    const systemTab: Tab = { type: TreeItemType.Tab, groupId, id: 'Settings' };
    const staleSavedTab: Tab = { type: TreeItemType.Tab, groupId, id: 'stale-saved-tab' };
    const restoredTab: Tab = { type: TreeItemType.Tab, groupId: null, id: 'restored-tab' };
    const group: Group = {
      type: TreeItemType.Group,
      id: groupId,
      colorId: 'charts.blue',
      label: 'Before restore',
      children: [systemTab, staleSavedTab],
      collapsed: false,
    };
    const treeDataProvider = new TreeDataProvider();

    try {
      treeDataProvider.setState([group, restoredTab]);

      const restoredGroup = treeDataProvider.restoreGroup(
        [restoredTab],
        { colorId: 'charts.green', label: 'Restored group', collapsed: true },
        groupId,
        [systemTab.id],
      );

      assert.deepStrictEqual(restoredGroup?.children, [systemTab, restoredTab]);
      assert.equal(systemTab.groupId, groupId);
      assert.equal(staleSavedTab.groupId, null);
      assert.deepStrictEqual(treeDataProvider.getState(), [restoredGroup, staleSavedTab]);
    } finally {
      treeDataProvider.dispose();
    }
  });

  test('saves the same live group twice without asking for a snapshot name', async () => {
    const extension = vscode.extensions.getExtension('jiapeiyao.tab-group');
    const uri = vscode.Uri.file(join(tmpdir(), `tab-group-save-without-name-${Date.now()}.txt`));
    const groupId = `tab-group-save-without-name-${Date.now()}`;
    const group: Group = {
      type: TreeItemType.Group,
      id: groupId,
      colorId: 'charts.green',
      label: 'Automatically named group',
      children: [{ type: TreeItemType.Tab, groupId, id: uri.toString() }],
      collapsed: false,
    };

    assert.ok(extension, 'The Tab Group extension should be available to the extension host.');
    await extension.activate();
    await vscode.workspace.fs.writeFile(uri, Buffer.from('saved group test'));
    await vscode.commands.executeCommand('vscode.open', uri, { preview: false });

    try {
      await vscode.commands.executeCommand('tabsTreeView.group.save', group);
      await vscode.commands.executeCommand('tabsTreeView.group.save', group);
    } finally {
      await closeTabs([uri.toString()]);
      await vscode.workspace.fs.delete(uri, { useTrash: false });
    }
  });

  test('reopens every saved text tab instead of replacing a previous tab', async () => {
    const prefix = `tab-group-saved-tabs-${Date.now()}`;
    const firstUri = vscode.Uri.file(join(tmpdir(), `${prefix}-first.txt`));
    const secondUri = vscode.Uri.file(join(tmpdir(), `${prefix}-second.txt`));
    const firstSavedTab = createSavedTextTab(firstUri);
    const secondSavedTab = createSavedTextTab(secondUri);

    await vscode.workspace.fs.writeFile(firstUri, Buffer.from('first'));
    await vscode.workspace.fs.writeFile(secondUri, Buffer.from('second'));

    try {
      await reopenSavedTab(firstSavedTab);
      await reopenSavedTab(secondSavedTab);

      const openTabIds = getOpenTabIds();
      assert.ok(openTabIds.has(firstSavedTab.id));
      assert.ok(openTabIds.has(secondSavedTab.id));
    } finally {
      await closeTabs([firstSavedTab.id, secondSavedTab.id]);
      await vscode.workspace.fs.delete(firstUri, { useTrash: false });
      await vscode.workspace.fs.delete(secondUri, { useTrash: false });
    }
  });

  test('restores available tabs when a saved group is only partially restorable', async () => {
    const prefix = `tab-group-partial-restore-${Date.now()}`;
    const availableUri = vscode.Uri.file(join(tmpdir(), `${prefix}-available.txt`));
    const missingUri = vscode.Uri.file(join(tmpdir(), `${prefix}-missing.txt`));
    const availableTab = createSavedTextTab(availableUri);
    const savedGroup: SavedGroup = {
      id: `${prefix}-group`,
      sourceGroupId: `${prefix}-source`,
      name: 'Partial restore',
      groupLabel: 'Partial restore',
      colorId: 'charts.green',
      collapsed: false,
      tabs: [availableTab, createSavedTextTab(missingUri)],
    };

    await vscode.workspace.fs.writeFile(availableUri, Buffer.from('available'));

    try {
      await vscode.commands.executeCommand('tabsTreeView.savedGroup.restore', savedGroup);

      assert.ok(getOpenTabIds().has(availableTab.id));
    } finally {
      await closeTabs([availableTab.id]);
      await vscode.workspace.fs.delete(availableUri, { useTrash: false });
    }
  });

  test('shows system tabs without a public input in the tab tree', async () => {
    const webviewTab = {
      label: 'Webview',
      input: new vscode.TabInputWebview('tab-group-test-webview'),
    } as vscode.Tab;
    const terminalTab = {
      label: 'Terminal',
      input: new vscode.TabInputTerminal(),
    } as vscode.Tab;
    const treeDataProvider = new TreeDataProvider();
    const systemTabs: vscode.Tab[] = [];

    try {
      for (const { command, label } of [
        { command: 'workbench.action.openSettings', label: 'Settings' },
        { command: 'workbench.action.openGlobalKeybindings', label: 'Keyboard Shortcuts' },
      ]) {
        await vscode.commands.executeCommand(command);
        const systemTab = vscode.window.tabGroups.all
          .flatMap(tabGroup => tabGroup.tabs)
          .find(tab => tab.label === label);

        assert.ok(systemTab, `Opening ${label} should create a system tab.`);
        systemTabs.push(systemTab);
        assert.equal(systemTab.input, undefined);
        assert.equal(toSavedTab(systemTab), undefined);
        const handler = getHandler(systemTab);
        assert.ok(handler);
        assert.equal(handler.createTreeItem(systemTab).label, systemTab.label);
        assert.equal(treeDataProvider.appendTabs([systemTab]), true);
        assert.ok(treeDataProvider.getTab(systemTab));
      }

      assert.equal(getHandler(webviewTab), undefined);
      assert.equal(getHandler(terminalTab), undefined);
    } finally {
      treeDataProvider.dispose();
      if (systemTabs.length > 0) {
        await vscode.window.tabGroups.close(systemTabs);
      }
    }
  });
});
