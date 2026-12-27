# PR workspace

The user opens a PR from the [PR list](./pr-list.md) or pastes its GitHub URL or `owner/repo#number` into the form above that list and chooses Open. `Back to PRs` (the arrow at the start of the workspace header), or Escape when no menu, dialog, or text field is taking it, closes the PR and returns to the list. From a workspace, `Open another PR` (the icon left of Reload) or ⌘L (Ctrl+L) opens the Command menu, which takes a URL or `owner/repo#number`. An open PR's address is `#/reviews/<owner>/<repo>/<number>`. The page shows the repository, the title and number, a state badge (Open, Draft, Closed, Merged), the author, the base and head branches, and the description as GitHub renders it. The workspace is pinned: "Head <sha>", after the branches on the tab row, shows the first seven characters of the head commit and stays put when the PR gets new commits, until the user chooses Reload. Text that isn't a PR URL leaves Open disabled; a PR that doesn't exist or can't be seen, and access GitHub refuses, each show their own alert with Back to PRs and Try again.

## Sub-features

- `pr-open` opens a PR from its URL, including `/files`-style tab URLs and URLs without `https://`.
- `pr-description` renders the description like GitHub: lists with markers, code, links, and images. An empty description reads "No description provided."
- `pr-description-edit` edits the description from the PR pane beside a Thread, when GitHub lets the user. Unsaved text stays while the user is on Code or another tab. If the description changed on GitHub meanwhile, Save shows what it reads now and offers "Replace it".
- `pr-images` opens description images in a modal gallery with click, wheel, and keyboard zoom, drag panning, Fit, and previous/next navigation. Zoom shortcuts work from every viewer control; gallery buttons retain focus when activated. Escape, Close, or the backdrop dismisses it and returns focus to the opening image. Comments and Reviews have their own galleries.
- `pr-pinned` shows "Head <short sha>" matching the PR's head commit when it was opened.
- `pr-reload` moves the pin to the PR's current head on Reload.
- `pr-switch` opens another PR from a workspace through the Command menu, from `Open another PR` or ⌘L; Escape closes it.
- `pr-invalid` leaves Open disabled for text that isn't a PR URL or owner/repo#number.
- `pr-not-found` shows "Pull request not found" with "<owner>/<repo>#<n> doesn't exist, or your GitHub token can't see it."
- `pr-denied` shows "GitHub denied access to <owner>/<repo>" with GitHub's reason, e.g. SAML enforcement.
- `pr-links` opens ordinary description links, including linked badges and GitHub file/directory pages, in the default browser. Image links open the gallery; modifier clicks retain the original link behavior. The Glass window never navigates away.

## How to get to it (user POV)

- Paste a URL into the `Open a PR` field above the PR list in Reviews and choose `Open` (or press Enter).
- With a PR open, choose `Open another PR` or press ⌘L, paste a URL, and press Enter.
- Choose `Reload` (the circular-arrow icon) at the top right of an open workspace.

## Driving it with glass-verify

Preconditions:

- For `pr-open`, `pr-switch`, `pr-invalid`, `pr-not-found`, and the empty description, a fake-GitHub run (`node $V launch --github fake`): it seeds any repository's PRs with head `h1` and no description, and answers unknown numbers as not found.
- For the rest, an explicitly selected real-GitHub run (`node $V launch --github real`) signed in with a token that can read public repos; `node $V doctor` passes.
- For `pr-reload`, push access to the kept probe repo `k-dang/glass-api-probe` (PR #1, branch `change`).

- **Open on fake GitHub (`pr-open`, `pr-pinned`, `pr-switch`, `pr-not-found`).** `type --role textbox --name "Open a PR" --text "github.com/octo-org/glass/pull/100/files"`, `press --key Enter`, `wait --text "Retry Draft saves after a dropped connection"`, then `wait --text "Head"`: "Head h1" and "No description provided." show. `click --role button --name "Open another PR"`, `type --role combobox --name "Search actions, or paste a PR" --text "octo-org/glass#9999"`, `wait --text "Open octo-org/glass#9999"`, `press --key Enter`, and `wait --text "Pull request not found"`: the detail reads "octo-org/glass#9999 doesn't exist, or your GitHub token can't see it." `click --role button --name "Back to PRs"`, then type `busy#1` into `Open a PR`: Open is disabled (check over raw CDP).
- **Open (`pr-open`, `pr-pinned`).** `node $V type --role textbox --name "Open a PR" --text "https://github.com/k-dang/glass-api-probe/pull/1"`, `node $V click --role button --name "Open"`, `node $V wait --text "Head"`, then snapshot and screenshot. "Head <sha>" matches `gh pr view 1 -R k-dang/glass-api-probe --json headRefOid`.
- **Switch (`pr-switch`).** With a PR open, `click --role button --name "Open another PR"` (or `press --key l --meta`). The snapshot shows `dialog "Command menu"`. `type --role combobox --name "Search actions, or paste a PR"` another PR's `owner/repo#number`; the menu shows `option "Open <owner>/<repo>#<n>"`. `press --key Enter`, and `wait --text` its title.
- **Description (`pr-description`).** Open a PR with a rich description, e.g. `https://github.com/pingdotgg/t3code/pull/18124` (images) or `/pull/18143` (bulleted list). Look at the screenshot: bullets show, images load, code spans are styled.
- **Edit the description (`pr-description-edit`).** In a `--demo` run, open the Thread "Pick up the README typo fix" and `click --role link --name "Open PR #2, checks passing"`. `click --role button --name "Edit description"`, `type --role textbox --name "Description" --text "Edited in Glass"`, `click --role button --name "Save Ctrl+↵"` (`Save ⌘↵` on macOS), and `wait --role button --name "Edit description"`: the pane shows the new text.
- **Images (`pr-images`).** Open `https://github.com/k-dang/project-glass/pull/774`, snapshot and screenshot the description, then `node $V click --role button --name "Preview Before"`. Capture the `Before` dialog and its `1 / 4` counter. Click `Zoom in`; screenshot the enlarged image. Drag it using raw CDP pointer events at the zoomable image button's bounds and check its scroll position changes. `Fit` restores the whole image; `Next image` shows `After` with `2 / 4`. Use raw CDP key events to verify plus/minus/0 zoom, arrow navigation at fit and panning with overflow, and Escape returning focus to `Preview Before`. Reopen and click the backdrop to dismiss. Check `location.href` still identifies the same PR throughout.
- **Viewer controls and anchoring (`pr-images`).** Tab to Previous image, Next image, and Close; plus/minus/0 still change zoom without moving focus. Activate Next image twice with Enter: the gallery advances twice and focus stays on Next image. At fit, record the image bounds and a pointer position inside it. Wheel-zoom by 1.5× (`deltaY = -Math.log(1.5) / 0.002` over raw CDP): once scrollbars appear, the image stays 1.5× as large and its point under the pointer stays within two pixels. Fit removes scrolling again.
- **Reload (`pr-reload`).** With probe PR #1 open, push a commit to its `change` branch from a temporary clone. The window still shows the old head. `node $V click --role button --name "Reload"`, then `node $V wait --text <new short sha>`.
- **Errors (`pr-invalid`, `pr-not-found`).** Type `k-dang/glass-api-probe/pull/1` (no host): the Open button is disabled (check over raw CDP). Type `https://github.com/k-dang/glass-api-probe/pull/9999` and Open: `wait --text "Pull request not found"`. The `alert` holds the title and detail, beside Back to PRs and Try again.
- **Links (`pr-links`).** Click a `link` in the description; evaluate `location.href` over raw CDP and it is still the PR's `glass://app/index.html#/reviews/<owner>/<repo>/<number>`.
- **Proof.** Snapshots and screenshots of each state, plus the head SHA before and after Reload.

## Gotchas

- `pr-denied` needs an organization that refuses your token (SAML, IP allow list) and usually can't be produced honestly; the backend tests cover it.
- GitHub answers the same for a private repo you can't see as for one that doesn't exist, so both show "Pull request not found".
- Run steps in sequence, waiting for visible results after each RPC.
- Reload is an icon button whose name isn't page text, so `wait --text Reload` never matches; wait for the PR's title or "Head" instead.
- `snapshot` doesn't print whether a button is disabled; check Open's `disabled` over raw CDP.
- Clicking an ordinary description link opens the user's browser; image previews stay inside Glass.
- `wait --text` reads body text and accessible StaticText (including shadow-root diffs), which don't include the URL field's value; check it in a `snapshot` instead.
