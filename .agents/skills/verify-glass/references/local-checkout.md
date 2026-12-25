# Linking a Local checkout

A Local Thread or Lead runs in a Local checkout. A git work tree with a GitHub remote (`origin` first, else any) links as `owner/repo`, any other git work tree by its folder name, and a folder outside every git work tree links as a plain folder the agent works in directly, so make that one outside this checkout. Glass links the top level of the work tree holding the chosen folder, so any folder inside this checkout, `.verify/` included, links `k-dang/project-glass` unless it is a clone of its own.

The native folder dialog is outside the window, so every `launch` preloads `scripts/folder-pick.cjs` into Electron's main process, replacing `dialog.showOpenDialog`: each pick takes the answer `choose-folder` set and clears it, and with nothing set returns as a cancelled dialog, so no native dialog opens. Electron logs each pick as `glass-verify: folder pick answered <path>` or `... cancelled`. The answer lives in the run's `state/`, so side-by-side runs keep their own; Glass outside a `launch` has no preload and opens its real dialog. If the preload is never loaded or can't replace the picker, `launch` and `doctor` fail on the folder picker; `electron.log` holds any error the preload hit.

1. Make the clone under `.verify/`. With `--github real`, `git clone` the repository. With fake GitHub, make a bare repository with one commit, then clone it under its GitHub URL: `git clone -c url.<bare repo's absolute path>.insteadOf=https://github.com/<owner>/<repo>.git https://github.com/<owner>/<repo>.git <folder>`. On `--demo`, clone `octo-org/api-gateway`: it is followed but not linked, and a Thread started in it uses local fake providers.
2. Open New Thread or New Lead, open the `Repository` combobox, and snapshot: the repository is missing from its options.
3. `node $V choose-folder <folder>`, then `click --role option --name "Choose folder…"`.
4. `wait --text "<owner>/<repo>"`: the Repository combobox now shows it. A refused folder shows Glass's own `Glass can't use that folder` alert instead.

This proves everything from the click onward: IPC, the renderer, the backend linking the checkout and validating the folder. The native dialog itself, its look and its parent window, is never shown.
