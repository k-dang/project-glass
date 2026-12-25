# App lifecycle

Opening Glass shows one "Glass" window while its backend starts; the backend's output goes to a log file; closing the window leaves both running in the tray on Windows and quits them on Linux. If the backend crashes, Glass restarts it with a new secret (on the same port if it is free) while the window shows "Reconnecting to Glass's backend…", and the window's calls work again once it is back. If the backend fails to start, or crashes four times without a minute's healthy run in between, the window shows an error screen with the log file's path and a "Relaunch Glass" button, which quits Glass and opens it again.

## Sub-features

- `life-open` opens a 1280×820 window titled "Glass", or "Glass (test)" with an orange icon and mark for a Glass on its own `GLASS_HOME`, as every run here is, showing an app icon rail ending in the connection avatar, and Dashboard.
- `life-backend` starts the backend on a localhost port (the last one, while it is free) behind a per-launch secret while the window loads; the window reaches it once it is up.
- `life-logs` appends structured backend diagnostics and Glass's start, restart, and give-up notes, one JSON line each, to `~/.project-glass/backend.log` across launches, moving it to `backend.previous.log` at launch once it passes 5 MB.
- `life-tray` on Windows, closing the window shows a tray icon named like the window and keeps the backend running; clicking the icon, choosing Open Glass, or launching Glass again opens a new window and removes the icon.
- `life-quit` Quit Glass in the tray menu, or closing the last window on Linux, quits Glass and frees the backend's port.
- `life-start-error` fills the window with "Glass's backend didn't start" when the backend fails to start four times in a row.
- `life-restart` restarts a backend that exits after starting with a new token (on the same port if it is free) while a "Reconnecting to Glass's backend…" banner shows above the page.
- `life-crash` fills the window with "Glass's backend keeps stopping" once restarts run out.
- `life-relaunch` "Relaunch Glass" quits and reopens Glass, whose new backend gets a new secret, usually on the same port.
- `life-outlive` a local Thread's running Turn keeps going after Glass quits, and its reply shows once Glass opens again.

## How to get to it (user POV)

- Launch Glass (`pnpm start`, or the packaged app).
- Close the window. On Windows, click the Glass icon in the tray, or right-click it for its menu.
- A failed start or a crash happens on its own; a crash usually heals, and only repeated ones end at "Relaunch Glass".

## Driving it with glass-verify

Preconditions:

- No live run with the same ID (`node $V list`).

- **Open (`life-open`, `life-backend`).** `node $V launch`, then `node $V doctor`. Every line is `OK`, including "Window shows the built renderer" and "Backend health". `node $V snapshot opened` shows `navigation "App areas"` with seven links from Dashboard to Settings, `main "Dashboard"`, and `heading "Dashboard"`.
- **Logs (`life-logs`).** The run's `GLASS_HOME` is `.verify/<id>/state/home`, so the log is `.verify/<id>/state/home/.project-glass/backend.log` and holds one JSON line per note: `"message":"Starting backend"` from the desktop, then `"message":"Listening on http://127.0.0.1:<port>"` from the backend, matching the backend URL `launch` printed. Rotation to `backend.previous.log` needs 5 MB of output; the main-process test covers it.
- **Quit (`life-quit`).** `node $V stop`. It requests app shutdown and prints `Backend port <port>: closed`; `backend.log` has a final desktop note `Backend stopped with code 130` within a second of the backend's last line, which means it shut itself down. A detached agent host can still log a warning afterward. A note 10 seconds later means `main` had to kill it. "Electron did not quit; killing its process tree" means the app did not quit by itself, which is a failure.
- **Tray (`life-tray`, Windows).** `node $V close-window`, then `doctor`: "Electron process" keeps its pid and only "Window shows the built renderer" fails. A Schedule added before closing still comes due; see [Schedules](schedules.md). `node $V launch-again` prints `Second copy (pid <pid>) exited; the running Glass has its window open`, `wait --text "Continue where you left off"` finds the new window, and `doctor` shows the same pid. The icon and its menu belong to the taskbar, outside CDP: reach them with Windows UI Automation (`Invoke` for a click and `ShowContextMenu` for the menu on the `NotifyItemIcon` named "Glass (test)", after invoking "Show Hidden Icons"), never the real mouse. The icon named "Glass" is the user's own; leave it alone.
- **Start error (`life-start-error`).** `node $V launch --github fake --fail-backend-start`. `node $V wait --text "didn't start"`, then `snapshot`/`screenshot`: `heading "Glass's backend didn't start"`, the log path, and `button "Relaunch Glass"`. `backend.log` shows four `Starting backend` notes, `Backend exited with code 1; restarting in` 500ms, 1s, and 2s, and `Backend exited with code 1; giving up`. A relaunch fails the same way in this mode.
- **Restart (`life-restart`).** `node $V launch --github fake`, `wait --text "Dashboard"`. The banner lasts only while the backend restarts, about a second and a half, so start `wait --text "Reconnecting" --timeout 20000` in a second shell before `node $V kill-backend`; a `wait` started after `kill-backend` returns usually misses it. The banner then clears; `doctor` then shows the same Electron pid and "Backend health" OK on the same port. Add a to-do to prove calls work again, and `backend.log` shows `Backend exited with code 1; restarting in 500ms`.
- **Crash and relaunch (`life-crash`, `life-relaunch`).** Run `kill-backend` four times within a minute, each once `doctor` shows Backend health OK again; a minute of healthy running between kills starts the count over. `wait --text "keeps stopping"` and capture `heading "Glass's backend keeps stopping"`. `click --role button --name "Relaunch Glass"`, `wait --text "Dashboard"`, then `doctor`: "Electron process" shows a new pid and "Backend health" is OK, usually on the same port: Glass reuses its last port while it is free, and only the secret is new. `backend.log` still holds the earlier launch's restarts and `giving up`, followed by a new `Listening on` line. `stop` then reports that new port closed.
- **Turn outlives the app (`life-outlive`).** `node $V launch --demo`, open the Thread `Look around the repository`, run `fake-model hold`, send "Outlive me", and `wait --text "Working"`. Then `node $V quit`, which closes Glass but keeps the run. The backend port closes; the port in `.verify/<id>/state/home/.project-glass/agent-host.json` still answers `/healthz`. Run `fake-model release`, then `node $V relaunch` and reopen the Thread: its reply, "Got it: “Outlive me”", shows once. `stop` with nothing running then ends that host process.
- **Proof.** `evidence/backend.log` and `evidence/electron.log` survive `stop`, with the `Listening on` line in the backend log, alongside `opened.aria.txt`.

## Gotchas

- `launch` waits up to 60s for the backend before reporting Ready, and stops early with the failure if the window reports one; read `.verify/<id>/state/electron.log` and the backend log before running `stop`.
- While Glass relaunches there is briefly no window. `wait` keeps looking for the new one; other commands fail until it is back, so `wait` first. `stop` follows a relaunch in progress to the new window.
- `doctor` fails "Backend health" while the error screen shows; that is expected there.
- The window's avatar names the login (`@octocat` on fake GitHub) only in its accessible name until its menu opens; wait for page text such as "Continue where you left off" instead.
- `kill-backend` fails with "nothing is listening" or "the backend is not up" while a restart is in progress; retry it once the banner clears.
- Relaunch opens Dashboard.
- The helper sets `GLASS_HOME` per run so it never touches the user's real `~/.project-glass`. `HOME` stays the user's, so `gh` still finds their login.
