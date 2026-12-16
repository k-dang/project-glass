# Full context and repository files

In Changes, the collapsed context above, between, and below a file's hunks can be expanded, up to the whole file; the extra lines come from the pinned Revision's base and head, not the PR's latest commit. A file whose full contents can't load leaves its diff as it was and shows "Couldn't expand <path>" with why above the workspace. The Repository tab swaps the sidebar for every file in the repository at the pinned head, with the PR's changed files marked, and a search box. Choosing a file shows its contents, highlighted, under its path; a binary or very large file shows "Binary file not shown" or "File too large to show" instead.

## Sub-features

- `context-expand` expands a hunk separator's unmodified lines from the file's full contents.
- `files-browse` lists the repository at the pinned head and opens any file, changed or not.
- `files-placeholders` shows the binary and too-large placeholders in Repository.

## How to get to it (user POV)

- Open a PR (see [PR workspace](./pr-workspace.md)), choose `Changes`, then the chevron on a separator such as "31 unmodified lines" or "More unchanged context may be available".
- Choose `Repository` in the header, then a file in its tree.

## Driving it with glass-verify

Preconditions: a real-GitHub run (`node $V launch --github real`). `k-dang/project-glass` PR #774 (merged) has files with collapsed context; `k-dang/glass-api-probe` PR #2 has a binary `image.bin`.

- **Expand (`context-expand`).** Open PR #774, choose `Changes`, `click --role treeitem --name LeadDock.tsx`, screenshot. The separator chevrons have no accessible name, but their labels expand too: `click --role StaticText --name "185 unmodified lines"`. Screenshot again: the file's first 185 lines show above its hunk.
- **Failed expand (`context-expand`).** On fake GitHub, open `octo-org/glass#100`, choose `Changes`, `fake-github down`, `click --role StaticText --name "More unchanged context may be available"`, and `wait --text "Couldn't expand greet.ts"`: the diff stays as it was.
- **Browse (`files-browse`).** Works on fake GitHub too (`octo-org/glass#101`). `click --role tab --name Repository`, `wait --text "Choose a file to read it at the head"`, screenshot: the tree shows the head's files with changed ones marked. Rows are `treeitem`s named by their file or folder name: click folders to open them (`src`, then `feature-001`), then `click --role treeitem --name index.ts` and `wait --text "src/feature-001/index.ts"`. Screenshot: the file shows with line numbers under its path.
- **Placeholders (`files-placeholders`).** Open probe PR #2, choose `Repository`, click `image.bin`, `wait --text "Binary file not shown"`.
- **Proof.** Screenshots of a separator before and after expanding, the repository tree, an open file, and the binary placeholder.

## Gotchas

- `text` doesn't include diff lines, and a snapshot splits them into tokens, so judge them from screenshots.
- The fake-GitHub and demo PRs have no collapsed context between hunks; their trailing "More unchanged context may be available" separators have no more lines to show. Use real GitHub to see lines appear; fake GitHub covers only the failed expand.
- A screenshot taken right after an expand can show the diff before its lines render; take another.
- Repository lists the repository once first opened; Reload lists it again at the new head.
