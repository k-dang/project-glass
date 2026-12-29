# Drafts

In Changes, hovering a line inside a diff hunk shows a `+` in its gutter; clicking it opens a dashed Draft card under the line, headed "Draft on line +N" (or "−N" on the old side), with the cursor in its text field. Typed text shows "Not saved" and a Save Draft button; Enter (or Save Draft) saves it, showing "Saving…", then "Saved privately" once it is on the user's GitHub pending review. Shift+Enter or Option+Enter adds a line. Edits made while a save is out stay "Not saved" until the next save. A failed save shows "Couldn't save", the reason, and Retry, keeping the text. When GitHub may have carried out a write whose reply was lost, the card stays unsaved, even with its old text back, until Retry, Save Draft or Delete has checked with GitHub, so the Review publishes only what the cards show. Saving a saved Draft with its text cleared deletes it from GitHub, leaving the empty card. Until a Draft is first saved, its card also offers Ask the agent (⌘Enter, Ctrl+Enter elsewhere; otherwise those keys save), which drops the Draft and asks its text as an Ask on the same line: a private answer under it, with nothing sent to GitHub. The `+` on context expanded around a hunk does nothing, since GitHub won't take a comment there. While a Draft is the only one on the PR, its card also offers Comment, disabled until it has text, which saves it and publishes it at once as a comment Review without the Review summary, then reloads; with a second Draft the button is gone. From Comment or Finish Review until the reload after GitHub takes the Review, Draft cards drop their status label and go read-only, with the spinner on Comment or Submit Review standing for the whole publish; the reload then replaces each published card with its Review thread. The header's Finish Review button counts Drafts, and Overview lists them under "Your Drafts · N", each with its file (which opens it in Changes) and Delete. After a push and Reload, Drafts GitHub reports outdated move to "Flagged drafts", each with the hunk it was written against. Reopening the PR, on any machine, shows the same Drafts. Reload, opening a PR, or submitting a Review locks Drafts until it finishes, first saving any "Not saved" text. Reload and leaving the PR ask before discarding Drafts whose save failed; submitting stops with "Some Drafts haven't saved to GitHub". A Draft whose Review was submitted elsewhere is never edited or deleted on GitHub: editing it saves its text as a new Draft, and deleting it only drops it from Glass.

## Sub-features

- `draft-create` opens a Draft from the gutter on either side and saves it on Enter.
- `draft-publish-now` publishes a lone Draft with Comment.
- `draft-edit` saves changed text; `draft-delete` removes a Draft, the last taking the pending review with it.
- `draft-lost-reply` recovers a Draft whose write reached GitHub but whose reply was lost.
- `draft-context` ignores the `+` on expanded context.
- `draft-stale` refuses a new Draft once the PR has moved past the pinned Revision, with Retry and a Reload hint.
- `draft-flagged` lists outdated Drafts with their hunk after Reload.
- `draft-adopt` loads Drafts already on the pending review, including ones written on GitHub.

## How to get to it (user POV)

- Open a PR (see [PR workspace](./pr-workspace.md)), choose a file in the sidebar, hover a line, click `+`.
- Overview lists the Drafts and Flagged drafts.

## Driving it with glass-verify

Preconditions, except for the fake-GitHub step and the everyday demo: a real-GitHub run (`node $V launch --github real`) as `k-dang`, who can push to the kept probe repo. Its PR #3 (`drafts-change` into `drafts-base`) changes line 20 of the 40-line `long.txt`, so lines 1–16 are context to expand. Start and end with no pending review on it: `gh api graphql` `pullRequest(number: 3) { reviews(states: PENDING) { totalCount } }`.

- **Fake GitHub (`draft-adopt`, `draft-edit`).** Without real writes: `node $V launch --github fake`, then open `octo-org/glass#94` ("Collapse resolved review threads"), which carries one saved Draft. `wait --text "Your Drafts"`: Overview lists "Your Drafts · 1" with `button "Delete Draft on greet.ts line +1"`, and the header has `button "Finish Review , 1 Draft"`. In Changes, `wait --text "Saved privately"`, `type --role textbox --name "Draft on greet.ts line +1" --text <text>`, `wait --text "Not saved"`, `press --key Enter`, `wait --text "Saved privately"`. As the PR's only Draft, its card shows `button "Comment with Draft on greet.ts line +1"`. A failed save runs on fake GitHub too: `fake-github 500`, type new text, `press --key Enter`, `wait --text "Couldn't save"`; then `fake-github ok` and `click --role button --name "Retry Draft on greet.ts line +1"` until "Saved privately". The fake diff has no context lines, so `draft-context`, `draft-stale`, and `draft-flagged` still need the probe repo.
- **Lost reply (`draft-lost-reply`).** On `octo-org/glass#94`: `fake-github lose-draft-replies`, change the Draft's text, `press --key Enter`, `wait --text "Couldn't save"`; type the old text back and `wait --text "Not saved"`. After `fake-github ok`, submitting publishes the old text. For a new Draft, open `#99`, start one from the gutter and save it the same way; after `fake-github ok`, Retry or Delete sends `PullRequestReviewThreads` before anything else in `fake-github.log`, and Retry sends no second `AddPullRequestReviewThread`.
- **The gutter `+`.** It is in the accessibility tree only while its line is hovered. `hover --role StaticText --name <a token of the line>` (copy it from a snapshot), then `click --role button --name "Start a Draft on this line"`. The first hover after the diff scrolls can miss: hover again if `click` finds no button. In Tour order the click can miss; choose Path order first.
- **Create and edit (`draft-create`, `draft-edit`).** Type with CDP `Input.insertText` (it goes to the focused field, proving focus), `wait --text "Not saved"`, press Enter, `wait --text "Saved privately"`; confirm the body, line, and `diffSide` with `gh api graphql` `reviewThreads { line diffSide comments { nodes { body state } } }`.
- **Context (`draft-context`).** Click the `+` on line 5 after expanding `long.txt`: no new textbox.
- **Stale (`draft-stale`).** With PR #3 open, push a commit to `drafts-change` from a temporary clone, then create a Draft: `wait --text "The pull request has new commits"`.
- **Flagged (`draft-flagged`).** Create a Draft on line +20, push a commit changing line 20, `click --role button --name Reload`, Overview: `wait --text "Flagged drafts"`.
- **Comment (`draft-publish-now`).** On the own-PR probe in [Submitting a Review](./submit-review.md) (PR #4), add one Draft, open the PR, choose Changes: `snapshot` shows `button "Comment with Draft on submit.txt line +2"`. Clicking it publishes a real comment: the card stays read-only with the spinner on Comment until the reload replaces it with "Unresolved Review thread on line +2" and its Reply box; delete it afterwards with `deletePullRequestReviewComment`.
- **Delete (`draft-delete`).** `click --role button --name "Delete Draft on long.txt line +18"`; the pending review's `totalCount` drops to 0 after the last.
- **Proof.** Screenshots of each state and the `gh api` answers.

### Check an Ask in the everyday demo

Run `node $V launch --demo` for local GitHub and local model responses. Use the default pi model or switch the Agent review engine in Settings → Agent reviews from **pi: gpt-test** to **Claude Code** or **Codex** and press Escape. From the Dashboard open **Rate-limit the public API** → **Changes** → **middleware.ts**. `hover --role StaticText --name clientKey` (line +14), `click --role button --name "Start a Draft on this line"`, type a question into `textbox "Draft on src/server/middleware.ts line +14"`, and `click --role button --name "Ask the agent about src/server/middleware.ts line +14"`.

The private answer should name the PR checkout and quote line 14. Every CLI reads the line locally. For Claude Code, look for `Read` followed by `StructuredOutput` in `evidence/services.log`. A mismatch should say the line couldn't be confirmed. A base-side Ask answers from the diff.

## Gotchas

- Every Draft created on the probe repo is real; delete them (in Glass or with `deletePullRequestReviewComment`) before stopping.
- After a failed save, Reload opens the `Discard unpublished feedback?` dialog. Choose Cancel to keep editing or Discard feedback to reload. Escape in a nonempty Draft opens `Delete this Draft?`; Cancel returns focus to the editor, and Delete Draft removes it. Escape dismisses an empty Draft immediately.
- A push to `drafts-change` moves the probe PR for later runs too; that's fine, it only needs line 20 to differ from the base.
