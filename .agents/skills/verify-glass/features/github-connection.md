# GitHub connection

Glass checks its GitHub connection when it opens. Settings' Repositories section starts with the GitHub connection, which shows the identity and token source, or the same problem with Try again. A problem replaces the Reviews area with a centered alert: a title, a detail line, a copyable `gh auth login` when signing in with the GitHub CLI would fix it, and a Try again button that re-checks without restarting and reads "Checking…" while it does.

## Sub-features

- `conn-gh` signs in from the GitHub CLI login ("Signed in with the GitHub CLI.").
- `conn-env` signs in from `GH_TOKEN` or `GITHUB_TOKEN` ("Signed in with GH_TOKEN." / "Signed in with GITHUB_TOKEN."); `GH_TOKEN` wins when both are set.
- `conn-none` shows "No GitHub credentials found" when there is no token anywhere.
- `conn-rejected` shows "GitHub rejected your token" when GitHub answers 401.
- `conn-unavailable` shows "Couldn't reach GitHub" with the reason on a non-200 answer or a failed connection.
- `conn-retry` re-checks on Try again and moves to whatever GitHub now answers.

## How to get to it (user POV)

- Open Glass; the status loads by itself. Open Settings to read the identity and token source.
- Choose `Try again` on the problem alert.

## Driving it with glass-verify

Preconditions:

- A fresh run in the GitHub mode each step names; `node $V doctor` passes.
- Glass opens on Dashboard, whose Activity card shows only a short alert with Retry. `click --role link --name Reviews` first: the alerts below replace the Reviews area.
- For `conn-gh`, `gh auth status` succeeds and neither `GH_TOKEN` nor `GITHUB_TOKEN` is set in your shell.

- **Real sign-in (`conn-gh`/`conn-env`).** `node $V launch --github real`, then open Settings' Repositories section and `node $V snapshot connected-real`. It shows `@<login>`, matching `gh api user --jq .login`, and "Signed in with <source>." for whichever credential your shell provides.
- **No credentials (`conn-none`).** `node $V launch --no-credentials`, then `node $V wait --text "No GitHub credentials found"`. The `alert` contains the detail "Run `gh auth login`, then try again. Glass reads GH_TOKEN and GITHUB_TOKEN only when it starts, so relaunch after setting one.", `button "Copy gh auth login"`, and `button "Try again"`.
- **Rejected token (`conn-rejected`).** `node $V launch --github fake --fake-mode 401`, then `node $V wait --text "GitHub rejected your token"`. Detail reads "The token from GH_TOKEN is invalid or expired. Replace it, then relaunch Glass.", with no copy button.
- **GitHub error (`conn-unavailable`).** `--fake-mode 500` shows "Couldn't reach GitHub" / "GitHub had a problem answering (HTTP 500). Try again in a moment.". `node $V fake-github down` then Try again shows "Check your internet connection, then try again.", and after `stop`, `evidence/backend.log` has a `GitHub request failed` warning whose `error.message` names the request and the transport error, such as `fetch failed: other side closed`. The detail in the window never shows raw transport errors or URLs.
- **Retry (`conn-retry`).** From the rejected state: `node $V snapshot rejected`, `node $V screenshot rejected`, `node $V fake-github ok`, `node $V click --role button --name "Try again"`, `node $V snapshot connected`, `node $V screenshot connected`. The alert gives way to the Review queue ("Your Review queue is empty"). Settings' Repositories section shows `@octocat` and "Signed in with GH_TOKEN.", and in the rejected state the same alert.
- **Proof.** After `node $V stop`, `evidence/fake-github.log` has a `GET /user -> <mode>` line per check, in order, plus one for each load of Dashboard's Activity card or Activity (e.g. `-> 401` then `-> ok`), alongside the before/after snapshots and screenshots.

## Gotchas

- The status checks once at startup. To see a different starting state, launch a new run; to see a change mid-run, use Try again.
- A real-GitHub run uses whatever credential your shell has. Unset `GH_TOKEN`/`GITHUB_TOKEN` to prove the `gh` path, and say which source the proof used.
- With `--github fake` the source label is always `GH_TOKEN` (the dummy token); `GITHUB_TOKEN` precedence needs a real run with only that variable set.
- `--no-credentials` combined with `--github fake` still has no token, so the fake is never called.
