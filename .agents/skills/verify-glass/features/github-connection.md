# GitHub connection

When Glass opens, the avatar button at the bottom of the app icon rail carries a status dot (pulsing while connecting, green when connected, red when not) and is named "Connecting to GitHub…", then either "@login · via <source>" or "Not connected to GitHub". Clicking it opens a menu that shows that label and a Keyboard shortcuts item. Settings' Repositories section starts with the GitHub connection, which shows the identity and token source, or the same problem with Try again. A problem replaces the Reviews area with a centered alert: a title, a detail line, a copyable `gh auth login` when signing in with the GitHub CLI would fix it, and a Try again button that re-checks without restarting and reads "Checking…" while it does.

## Sub-features

- `conn-gh` signs in from the GitHub CLI login ("via the GitHub CLI").
- `conn-env` signs in from `GH_TOKEN` or `GITHUB_TOKEN` ("via GH_TOKEN" / "via GITHUB_TOKEN"); `GH_TOKEN` wins when both are set.
- `conn-none` shows "No GitHub credentials found" when there is no token anywhere.
- `conn-rejected` shows "GitHub rejected your token" when GitHub answers 401.
- `conn-unavailable` shows "Couldn't reach GitHub" with the reason on a non-200 answer or a failed connection.
- `conn-retry` re-checks on Try again and moves to whatever GitHub now answers.

## How to get to it (user POV)

- Open Glass; the status loads by itself. Click the rail avatar to read it in its menu, or open Settings.
- Choose `Try again` on the problem alert.

## Driving it with glass-verify

Preconditions:

- A fresh run in the GitHub mode each step names; `node $V doctor` passes.
- Glass opens on Dashboard, whose Activity card shows only a short alert with Retry. `click --role link --name Reviews` first: the alerts below replace the Reviews area.
- For `conn-gh`, `gh auth status` succeeds and neither `GH_TOKEN` nor `GITHUB_TOKEN` is set in your shell.

- **Real sign-in (`conn-gh`/`conn-env`).** `node $V launch --github real`, then `node $V snapshot connected-real`. The rail avatar is `button "@<login> · via <source>"`, with `@<login>` matching `gh api user --jq .login`, followed by the source label for whichever credential your shell provides.
- **No credentials (`conn-none`).** `node $V launch --no-credentials`, then `node $V wait --text "No GitHub credentials found"`. The `alert` contains the detail "Run `gh auth login`, then try again. Glass reads GH_TOKEN and GITHUB_TOKEN only when it starts, so relaunch after setting one.", `button "Copy gh auth login"`, and `button "Try again"`.
- **Rejected token (`conn-rejected`).** `node $V launch --github fake --fake-mode 401`, then `node $V wait --text "GitHub rejected your token"`. Detail reads "The token from GH_TOKEN is invalid or expired. Replace it, then relaunch Glass.", with no copy button.
- **GitHub error (`conn-unavailable`).** `--fake-mode 500` shows "Couldn't reach GitHub" / "GitHub had a problem answering (HTTP 500). Try again in a moment.". `node $V fake-github down` then Try again shows "Check your internet connection, then try again.", and after `stop`, `evidence/backend.log` has a `GitHub request failed` warning whose `error.message` names the request and the transport error, such as `fetch failed: other side closed`. The detail in the window never shows raw transport errors or URLs.
- **Retry (`conn-retry`).** From the rejected state: `node $V snapshot rejected`, `node $V screenshot rejected`, `node $V fake-github ok`, `node $V click --role button --name "Try again"`, `node $V snapshot connected`, `node $V screenshot connected`. The rail avatar is `button "@octocat · via GH_TOKEN"` with a green dot, and the alert gives way to the Queue ("Your Queue is empty"). `click --role button --name "@octocat · via GH_TOKEN"` opens `menu "@octocat · via GH_TOKEN"` with `menuitem "Keyboard shortcuts ?"`; Settings shows `@octocat` and "Signed in with GH_TOKEN.", and in the rejected state the same alert.
- **Proof.** After `node $V stop`, `evidence/fake-github.log` has a `GET /user -> <mode>` line per check, in order, plus one for each load of Dashboard's Activity card or Activity (e.g. `-> 401` then `-> ok`), alongside the before/after snapshots and screenshots.

## Gotchas

- The status checks once at startup. To see a different starting state, launch a new run; to see a change mid-run, use Try again.
- Until its menu is open, the status lives only in the avatar button's accessible name, so `wait --text` can't see it; use `wait --role button --name "@octocat · via GH_TOKEN"`, with the login and source you expect.
- A real-GitHub run uses whatever credential your shell has. Unset `GH_TOKEN`/`GITHUB_TOKEN` to prove the `gh` path, and say which source the proof used.
- With `--github fake` the source label is always `GH_TOKEN` (the dummy token); `GITHUB_TOKEN` precedence needs a real run with only that variable set.
- `--no-credentials` combined with `--github fake` still has no token, so the fake is never called.
