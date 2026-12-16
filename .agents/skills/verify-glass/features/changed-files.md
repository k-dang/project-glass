# Changed files

An open PR workspace has three tabs in its header: Overview (the description), Changes, and Repository (see [Full context and repository files](./full-context.md)). Changes stacks every changed file's diff at the pinned Revision in one scroll, each under a header with its change type, path (a rename shows old → new), and line counts. Files with a diff start expanded, except ones the current Agent review marks Low attention; a chevron opens or closes any file with a diff. Collapsing a file whose header is stuck at the top keeps that header at the top. Binary files, diffs too large to show, empty files, and files with no text changes show their reason in the header instead of a diff. One toolbar button, "Show split diffs" or "Show unified diffs", switches the diff layout. Each file header and tree row has a Viewed checkbox (`Viewed: <path>`); ticking one collapses the file and the toolbar's "x/N viewed" counts it. Ticking it in the file header also scrolls to the next file not yet viewed; ticking it in the tree leaves Changes where it is. The sidebar's Diff stats table shows the Revision's Files, Additions, and Deletions. The workspace tabs sit at the left of a row below the PR's title and actions, with the branches, Head, and status chips on its right. The active underline meets the header divider, and switching tabs is immediate. The sidebar tabs use smaller, regular-weight labels and icons with a subtle selected background, below the workspace tabs. Notes shows its count only when nonzero. The Tree tab shows neutral filenames and muted line counts, with color reserved for compact change indicators; the diffs come in the tree's order, folders first. Choosing a file selects it, opens it if collapsed, and scrolls Changes to it, from either tab. Keyboard selection in the tree jumps immediately; mouse selection scrolls smoothly. Scrolling Changes leaves the selection alone. With focus in the diffs, Ctrl+F (⌘F on macOS) finds text across every file, collapsed ones included.

## Sub-features

- `files-tree` lists every changed file with its change type and line counts, in the same order as the diffs; choosing one opens it and scrolls Changes to it.
- `files-diff` stacks each file's diff, with renames as "old → new", in Unified or Split.
- `files-placeholders` shows "Binary file not shown", "Diff too large to show", "Empty file", and "No text changes" (a pure rename or a mode change) in the file's header.
- `files-find` searches every diff's lines with match case, whole word, and regex, shows "N of M", and opens a collapsed file holding the current match.

## How to get to it (user POV)

- Open a PR (see [PR workspace](./pr-workspace.md)), then choose `Changes` in its header, or a file in the sidebar tree.
- Choose the chevron beside a file's badge to open or close its diff.
- Choose `Show split diffs` or `Show unified diffs` above the files.
- Choose `Overview` to return to the description.

## Driving it with glass-verify

Preconditions: a real-GitHub run (`node $V launch --github real`) and access to the kept probe repo `k-dang/glass-api-probe`. PR #2 (branch `file-kinds`) holds a deleted, empty, binary, too-large, purely renamed, and renamed-and-edited file. Everything else runs on fake GitHub (`node $V launch --github fake`): `octo-org/glass#101`, "Wide change across 150 files", is 150 generated files of 40 lines each, long enough to scroll and the same every time. For diffs with real content, use the demo's `octo-org/hello-world#1`.

- **Tree (`files-tree`).** Open `https://github.com/k-dang/glass-api-probe/pull/2`, `wait --text "Tree"`, then `snapshot`: each `treeitem` carries its counts and change letter.
- **Diffs (`files-diff`, `files-placeholders`).** `click --role tab --name Changes`, then screenshot. Every line of a hunk shows on its own row; placeholder files show their reason in the header. `click --role button --name "Show split diffs"` switches layout, and the button then reads "Show unified diffs".
- **Choosing.** On the demo's PR #1, `click --role treeitem --name middleware.ts`, then screenshot once the smooth scroll settles: that file's header is at the top, open even if previously collapsed, and its row is selected. Collapse it with its chevron: the next diff is the next file in the tree (`CHANGELOG.md`, since folders come first).
- **Keyboard choosing.** On `octo-org/glass#101`, click a tree file, then `press --key End` and `press --key Enter`: Changes jumps directly to the last file without sliding through the intervening diffs. Home, ArrowDown twice (past the two folders), Enter returns to the first file immediately. Enter again reselects it without motion. Clicking another file afterward still scrolls smoothly.
- **Notes.** On probe PR #2, choose `tab "Notes 2"` in the sidebar: each line Review thread and Draft is listed under its file. `click --role button --name "Show Review thread on renamed.txt line 2"`: Changes opens with that line highlighted and its Review thread below.
- **Filter and search.** In the sidebar's `Tree` tab, `type --role textbox --name "Search…" --text ren`: the tree narrows to the three paths holding "ren". Choosing one selects it and keeps the search; Escape in the search box clears it and shows every file again. `click --role button --name "Filter by change type"`, then `click --role checkbox --name "Deleted 2"`: only the deleted files remain, and the button reads "Filter by change type, 1 chosen" with a dot. Unchecking it shows every file again. Alt-click (show one type only) needs a modifier `glass-verify` can't send.
- **Toolbar on fake GitHub.** Open `octo-org/glass#101`, choose Changes, `wait --text "150 files changed"`, then drive the buttons below; the snapshot shows `button "Show src/feature-001/index.ts"` after collapsing. `click --role checkbox --name "Viewed: src/feature-002/index.ts"`, then `wait --text "1/150 viewed"`: that ticks the tree's checkbox, the first match. `click --role button --name "Hide file panel"` leaves only the headers', so `click --role checkbox --name "Viewed: src/feature-001/index.ts"` then brings `src/feature-003/index.ts`, the next file not yet viewed, to the top.
- **Toolbar.** On the same PR's Changes: `click --role button --name "Collapse all files"` collapses every file; the same button then reads "Expand all files". "Show split diffs" switches layout. "Display settings" opens checkboxes for Word wrap, Line numbers and Backgrounds, and Bars / + / − / None change markers; each applies to every file at once. With wrap off, choosing a file in the tree still lands its header at the top.
- **Anchoring.** Scroll into the middle of a long diff with `scroll --by 9000` so its header is stuck at the top, then collapse it from that header: its header stays at the top with the next file below.
- **Find (`files-find`).** On `octo-org/glass#101`'s Changes, click a diff line (`click --role StaticText --name export`), then send Ctrl+F as raw CDP `Input.dispatchKeyEvent` (`key: "f"`, `code: "KeyF"`, `modifiers: 2`; `4` on macOS) and the query with `Input.insertText`. Screenshot: the find panel at the top right reads "n of N" with matches highlighted. Enter moves to the next match. After "Collapse all files", a query opens the file holding its first match. Escape removes the panel. In the Repository tab, Ctrl+F opens nothing.
- **Proof.** Snapshots and screenshots of the tree, the stacked diffs, the placeholders, and manual collapse and expand.

## Gotchas

- `text` doesn't include a diff's lines. A snapshot does, split into one `StaticText` per token, without their colors or sides, so judge diffs from screenshots.
- A diff's lines all running together on one row means its styles failed to load.
- Editing most of a renamed file makes Git, and so GitHub, report it as a delete plus an add.
- The tree and the diffs render only what's on screen: a tree row scrolled out of view has no `treeitem` to click.
- `type` presses Ctrl+A before pasting, and Ctrl+A in an empty `Search…` field selects every visible row, so a typed search starts with extra rows selected. Choose a row first to reset the selection.
