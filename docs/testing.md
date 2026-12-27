# Testing

Use Node.js 20 or newer and install dependencies from the committed lockfile:

```bash
npm ci
```

## Automated Checks

Run the checks below before opening a pull request or preparing a release:

```bash
npm run lint
npm run test:unit
npm run compile
npm run test:e2e
npm run package
```

| Command             | Coverage                                                                                                                                                                                                                                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`      | TypeScript style and static analysis.                                                                                                                                                                                                                                                                                                                |
| `npm run test:unit` | Grouping, ungrouping, lifecycle, and pure utility behavior.                                                                                                                                                                                                                                                                                          |
| `npm run compile`   | Strict TypeScript compilation.                                                                                                                                                                                                                                                                                                                       |
| `npm run test:e2e`  | Extension-host smoke test for activation, List/Tree view switching, derived root and grouped folder trees, Recent Tabs, Saved Groups, root URI sorting across root and grouped tabs, group-name sorting, independent group URI sort controls, input-less system-tab listing and mixed snapshot filtering, plus webview and terminal-input rejection. |
| `npm run package`   | Production VSIX build and package contents.                                                                                                                                                                                                                                                                                                          |

On macOS, `test:e2e` uses the installed VS Code application when available. Set `VSCODE_TEST_EXECUTABLE` to an executable path on another platform, or set `VSCODE_TEST_DOWNLOAD=true` to use a downloaded runtime. On headless Linux, run the command through `xvfb-run -a npm run test:e2e`.

To run the local release gate without publishing to Marketplace:

```bash
npm run publish:local -- --package-only
```

Use `--skip-e2e` only when a local VS Code runtime is unavailable. CI and tag-based releases always run the extension-host test.

## Release File Checks

Validate the native preview/tag path filters, preparation, and merge workflows with `actionlint .github/workflows/pre-release.yml .github/workflows/release-prep.yml .github/workflows/merge-release-prep.yml .github/workflows/tag-promoted-release.yml`.

In a test repository, verify that documentation-, test-, and CI-only pushes to `dev` do not start the preview workflow. A promotion PR containing only those changes must receive a successful `stable-release-prep` status without a release-prep PR or stable tag. Runtime or manifest changes must still follow the normal release gates. Keep preview/tag path patterns and the inline preparation file check consistent. Explicit stable tags remain publishable regardless of changed paths.

## Release Version Checks

Run `npm run test:unit -- --runInBand src/test/resolveReleasePrep.test.ts src/test/prepareRelease.test.ts src/test/releasePrepWorkflow.test.ts src/test/mergeReleasePrep.test.ts` for version selection, notes, preparation checkout, and merge eligibility. Cover an untagged stable version being reused, a tagged stable version advancing one patch without next-lane previews, and a published next-lane preview advancing to the next even minor. Older, unrelated, or malformed preview tags must not cause a minor jump.

In a test repository with the separate review and required-check rulesets, verify that a promotion creates a prep PR when its branch is absent and updates it when the branch already exists. Verify that the release app merges the prep PR only after CI passes, without approval, while ordinary PRs still require approval. Failed, stale, forked, non-bot, and unexpected-file PRs must not merge. Verify that release-preparation commits do not publish previews. Use **Tag Promoted Stable Release** -> **Run workflow** to recover a missing tag from the current `main` commit without changing its version; existing tags pointing elsewhere must be rejected.

## Manual Acceptance

1. Open the repository in VS Code and start **Run Extension** with `F5`.
2. In the Extension Development Host, open at least three files and open the **Tab Group** activity-bar view.
3. Complete the following checks.

### Grouping

- Drag a root tab onto another root tab and confirm the naming prompt is prefilled with the lowest unused **Group N** name. Accept or cancel the prompt and confirm the generated name remains.
- Submit an empty or whitespace-only name when creating or renaming a group and confirm a unique **Group N** default is used. Cancel a rename and confirm the existing name is unchanged.
- With **Group 1** and **Group 3** already used, create another group and confirm its default is **Group 2**. Remove **Group 1** and confirm surviving groups keep their names after reordering and reloading.
- Confirm each tab appears exactly once in the tree.
- Drag another root tab onto the group and confirm it joins that group.
- Drag a grouped tab onto the view background and confirm it returns to the root list.
- Select a group, use the top-right **Change Group Color** action (or the group item action), choose a color, and confirm the colored group icon and color name update.
- Name a group **1**, then try naming a new group **1** or entering the same name with surrounding spaces. Confirm the input reports **A group with this name already exists.** and requires a distinct name or cancellation.
- Rename another group to **1** and confirm the same validation appears without changing either group or its saved snapshot. Keeping a group's own name should remain valid.
- In List and Tree views, confirm distinctly named groups retain their own tabs and expand/collapse independently after reordering and reloading. Existing duplicate names from older workspace state are preserved until renamed to unique names.

### Tab And Group Actions

- In both List and Tree views, right-click a grouped tab and confirm **Remove from Group** and **Close** appear. An ungrouped tab should offer **Close**, but not **Remove from Group**. Repeat using the keyboard context menu and confirm the existing hover buttons remain available.
- Choose **Remove from Group** and confirm the tab returns to the root without closing its editor. Choose **Close** and confirm only that tab closes.
- Right-click a live group and confirm **Rename Group**, **Ungroup**, and **Close Grouped Tabs** appear. Rename the group, then use **Ungroup** and confirm its tabs remain open at the root.
- Create another group and use **Close Grouped Tabs**; confirm unrelated tabs remain open. Check the group menu before and after sorting its tabs so both sort directions retain these actions.
- In **Recent Tabs**, confirm **Close** is available on right-click and hover. Confirm live-tab and live-group actions do not appear on directory rows or saved snapshots.

### Sorting And Toolbar

- Open the Tabs view title **...** menu, choose **View as Tree**, and confirm all resource-backed tabs appear in one directory tree, including tabs from named groups, with shared ancestor levels collapsed into a single root and single-child folder chains displayed compactly. Open a resource outside the current workspace and confirm it remains a direct tab item instead of exposing its absolute parent directories; hover it and confirm its full location is available in the tooltip.
- Confirm the view menu now offers **View as List**, and switch back to verify the flat list is restored. Reload the window and confirm the selected view mode is retained.
- In Tree view, confirm **Manual Reorder** and its ordered-list icon are unavailable. Switch to List view and confirm they return; predefined URI sort actions remain available in both views.
- In Tree view with tabs from the same directory split across a live group and the root, use the folder save action on the top-level folder and confirm the snapshot contains every open tab under that real directory and is named with its relative path. Save the same folder again and confirm the existing snapshot updates instead of creating a duplicate.
- Use **Manual Reorder**, confirm the title becomes **Tabs (Reordering)**, reorder tabs or groups, and select **Done**. Confirm the title returns to **Tabs**. Also confirm switching to Tree view while reordering removes the title suffix.
- Confirm ordering changes without changing group membership.
- Try to drop a root tab into a group and a grouped tab onto the root while sorting; confirm both drops are ignored.
- Use the view-title ascending sort control to sort root tabs and every group's tabs by File URI A-Z, and root groups by name A-Z, then confirm it changes to the descending control and reverses all three orders on the next click.
- Use a group sort control and confirm it sorts only that group's children and changes only that group's next-sort direction.
- Sort one group, then confirm the view-title sort direction is unchanged and another group retains its own direction.
- Run a root sort after changing a group direction and confirm every group control resets to the root's next-sort direction.
- In the Saved Groups panel, use the sort control in both directions and confirm snapshots are ordered by name and the selected direction changes for the next click.
- Confirm root tabs keep their root positions, group membership is unchanged, tabs in other groups are unchanged, and VS Code's native editor-tab order is unchanged.
- Use **Collapse All** and **Expand All** when available.
- When groups exist, use **Reset All**, confirm the warning, and verify that cancelling leaves the groups unchanged. Confirming removes groups while open tabs remain listed at the root. After all groups are removed, confirm the **Reset All** action is hidden.
- With no saved groups, verify that **Delete All** is hidden. Save a group and verify the action returns; cancel its warning and confirm the saved group remains. Confirming **Delete All** removes all saved groups and hides the action again.

### Persistence And Synchronization

- Collapse a group, run **Developer: Reload Window**, and confirm the group membership, order, and collapsed state are restored.
- Confirm the selected group color is restored after reloading the window.
- Open a file and confirm it appears in the tree; close its native editor tab and confirm it disappears.
- Select a tree item and confirm the corresponding editor becomes active.
- Focus the Tabs or Recent Tabs list with the keyboard, use Up/Down to select a tab or live group, and press Ctrl+Backspace/Ctrl+Delete (Cmd+Backspace/Cmd+Delete on macOS); confirm the selected item closes. Then focus the editor and confirm those keys retain their normal editing behavior.
- Select an editor tab inside a collapsed group and confirm only its containing group and folder path expand, the active tab is selected, and editor focus remains unchanged.

### Saved Tab Groups

- Create a group containing at least two text files, then choose **Save Group...** from its context menu and confirm no name prompt appears.
- Save a legacy unnamed group and confirm the snapshot uses the live group's ID as its stable identity and displays **untitled**.
- Rename the live group and confirm its saved snapshot title changes from **untitled** or the previous name to the new group name.
- Expand the **Saved Groups** panel, which starts collapsed, and confirm the saved snapshot name and tab count appear.
- Use the single Saved Groups panel toolbar toggle to expand all snapshots and collapse them again.
- Confirm the Tabs view title bar has no **Restore Saved Group...** action; restore controls appear in the **Saved Groups** panel and the Command Palette.
- Expand the saved snapshot and confirm each saved file appears as a read-only child item.
- Save two files with the same name from different folders and confirm their child items show the shortest distinguishing parent paths.
- Remove one tab from the same live group, save it again, and confirm the existing snapshot updates its tab count instead of creating a second snapshot.
- Close both native editor tabs and confirm the live group disappears from the Tabs view.
- Use the snapshot's folder action and confirm both files reopen in a group with the saved label, color, order, and collapsed state.
- Add another restorable tab to that live group, restore the snapshot again, and confirm the extra tab returns to the root list while the restored group matches the snapshot.
- Restore the snapshot when one of its files is already open and confirm the file is reused instead of duplicated.
- Run **Developer: Reload Window** and confirm the snapshot remains available in the restore picker.
- Rename or remove one saved file, restore the snapshot, and confirm the available files reopen, a warning appears, and the snapshot remains available.
- Use the snapshot's trash action in the **Saved Groups** panel, confirm deletion, and verify it no longer appears in the panel or restore picker.
- Create two non-overlapping snapshots, use **Restore All Saved Groups** from the Saved Groups panel toolbar, and confirm both restore. When snapshots share a tab, confirm the shared tab remains in the first saved group shown in the panel.
- Sort snapshots in the Saved Groups panel, then use **Restore All Saved Groups** and confirm the sorted first snapshot wins when snapshots share a tab.
- Include a missing file in a snapshot, use **Restore All Saved Groups**, and confirm the final warning reports the failed saved tab.
- Use **Delete All Saved Groups** from the panel toolbar, confirm deletion, and verify the panel and restore picker are empty.

### Unsaved File Decoration

- Modify an open text file without saving and confirm the unsaved decoration appears in the tree.
- Save the file and confirm the decoration disappears.

### Recent Tabs

- Open several ungrouped files and activate them in different orders; confirm **Recent Tabs** lists the most recently activated tab first.
- Drag a tab from **Recent Tabs** onto an existing group and confirm it disappears from **Recent Tabs** after grouping.
- Ungroup the tab and confirm it returns to **Recent Tabs** in its tracked position.

### Add to Chat

- In **Saved Groups**, use the leftmost **Add to Chat** button and the context-menu action on a collapsed saved group and an individual saved file. Confirm the stored files attach without reopening tabs or changing the snapshot.
- Use Ctrl-click and Shift-click in **Saved Groups** to select multiple groups and files, including overlapping groups and a group with its child. Confirm each resource attaches once. Check saved diffs attach their modified resource and unsupported URI schemes are skipped.
- Enable GitHub Copilot Chat. Right-click a tab in **Tabs** or **Recent Tabs**, choose **Add to Chat**, and confirm its file is attached to the chat input without submitting a message.
- Hover a tab or live group in **Tabs**, or a tab in **Recent Tabs**, and confirm the attach button has an **Add to Chat** tooltip. Click it and confirm the same attachment behavior as the context-menu action. Disable chat and confirm the button is hidden.
- Repeat with a collapsed live group in both List and Tree views; confirm all supported files in the group are attached.
- Select multiple tabs and groups, including a group and one of its children; confirm each file is attached only once. Right-click an unselected tab and confirm only that tab is attached.
- In both **Tabs** and **Recent Tabs**, use Ctrl-click to select separate tabs and Shift-click to select a range. Confirm earlier items remain selected and adding items does not activate an editor. In **Tabs**, confirm editor updates do not clear a multi-selection; selecting a single tab should still activate its editor.
- Add a diff tab and confirm only its modified file is attached. Check notebook, remote, and untitled resources when available.
- Include a system tab or a virtual resource with an unsupported URI scheme in a group; confirm supported files still attach. A selection containing only unsupported tabs should show an informational message and attach nothing.
- Use the keyboard context menu on a focused tab or group and confirm **Add to Chat** is available. Disable chat and confirm the menu action is hidden.

### Supported Tab Inputs

- Confirm text editors, text diffs, custom editors, notebooks, and notebook diffs can be listed, grouped, selected, reopened from the Tab Group view, and restored from a saved group when their provider is available.
- Open Settings, Keyboard Shortcuts, and an extension detail page. Confirm each appears in the Tabs tree and can be grouped or closed while it remains open.
- Create a group containing a text editor and an input-less system editor tab, save it, and confirm the snapshot retains the text editor while reporting the skipped live-only tab.
- Restore that snapshot while the live group still contains the system editor tab, and confirm the system tab remains in the restored group while added restorable tabs return to the root list.
- Create a group containing only input-less system editor tabs and confirm saving reports that it contains no restorable tabs.
- Confirm terminal and webview panel tabs, plus unknown inputs without a stable current-session identity, are omitted.

### Packaged Extension

- Run `npm run package`.
- Install `tab-group-<version>.vsix` with **Extensions: Install from VSIX...**.
- Repeat the grouping and toolbar checks in a normal VS Code window.
