const scenario = process.env.GLASS_DEMO_WINDOW

const seeds = process.env.GLASS_DEMO_SEED === "1"

const controls = process.env.GLASS_DEMO_CONTROLS

delete process.env.GLASS_DEMO_WINDOW

delete process.env.GLASS_DEMO_SEED

delete process.env.GLASS_DEMO_CONTROLS

const PAINT_DEADLINE_SECONDS = 30

const RENDERER_STATE = `({
  readyState: document.readyState,
  visibilityState: document.visibilityState,
  busy: document.querySelectorAll('[aria-busy]:not([aria-busy="false"])').length,
  text: document.body?.innerText.slice(0, 4000) ?? null,
})`

if (process.type === "browser") {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(
    `--require "${__filename.replaceAll("\\", "/")}"`,
    "",
  ).trim()

  // WARNING: Electron is unavailable until after NODE_OPTIONS preloads run.
  process.nextTick(() => {
    const { app, dialog, Menu } = require("electron")
    const home = process.env.GLASS_HOME
    app.once("browser-window-created", (_, window) => {
      const created = performance.now()
      const sinceCreated = () => Math.round(performance.now() - created)

      const settled = {
        readyToShow: null,
        backend: null,
        ...(seeds && { seeding: null }),
        paint: null,
      }

      const consoleErrors = []

      const noteConsoleError = ({ level, message, sourceId, lineNumber }) => {
        if (level === "error" && consoleErrors.length < 50)
          consoleErrors.push({
            atMs: sinceCreated(),
            message: message.slice(0, 500),
            source: `${sourceId}:${lineNumber}`,
          })
      }

      window.webContents.on("console-message", noteConsoleError)

      let finished = false

      const fail = (reason) => {
        if (finished) return
        finished = true
        clearTimeout(deadline)
        console.error("[dev] Could not show the demo Dashboard:", reason)
        app.exit(1)
      }

      const reportStall = async () => {
        try {
          const renderer = await Promise.race([
            window.webContents.executeJavaScript(RENDERER_STATE),
            new Promise((resolve) => setTimeout(resolve, 5000, "No answer in 5 s")),
          ]).catch((error) => `Could not read: ${error.message}`)

          console.error(
            `[dev] The demo window after ${sinceCreated()} ms:`,
            JSON.stringify(
              { settledAtMs: settled, url: window.webContents.getURL(), renderer, consoleErrors },
              null,
              2,
            ),
          )
        } catch (error) {
          console.error("[dev] Could not describe the demo window", error)
        }

        fail(`it did not paint within ${PAINT_DEADLINE_SECONDS} s; its state is logged above`)
      }

      const deadline = setTimeout(() => void reportStall(), PAINT_DEADLINE_SECONDS * 1000)

      const track = (part, promise) =>
        promise.then((value) => {
          settled[part] = sinceCreated()

          return value
        })

      const readEndpoint = () =>
        window.webContents.executeJavaScript("window.glass.backendEndpoint()")

      if (controls) {
        // WARNING: Chromium draws hidden windows at 1 fps, so the wait for a painted Dashboard would take seconds. The window shows transparent until then, unthrottled because Windows stops drawing a window another window covers; background launches stay transparent through apps/desktop/e2e/background.cjs. Linux skips the transparency, because Chromium draws transparent windows there at 1 fps too.
        if (process.platform !== "linux") window.setOpacity(0)
        window.webContents.setBackgroundThrottling(false)
        window.show = window.showInactive.bind(window)

        const reset = () => process.send("reset", () => app.quit())

        process.on("message", (message) => {
          if (message === "reset") reset()
        })

        window.webContents.on("before-input-event", (event, input) => {
          const modifier = process.platform === "darwin" ? input.meta : input.control

          if (input.type !== "keyDown" || !modifier || !input.shift || input.code !== "KeyD") return
          event.preventDefault()

          if (input.isAutoRepeat) return

          void import("./demoControls.ts").then(({ demoControls }) => {
            const { offline, comment, held } = demoControls(home)

            Menu.buildFromTemplate([
              { label: "Demo controls", enabled: false },
              { type: "separator" },
              {
                label: "GitHub API offline",
                type: "checkbox",
                checked: offline.active(),
                click: (item) => offline.set(item.checked),
              },
              {
                label: "Queue comment on Rate-limit the public API",
                click: comment.queue,
              },
              {
                label: "Hold model responses",
                type: "checkbox",
                checked: held.active(),
                click: (item) => held.set(item.checked),
              },
              ...(controls === "everyday"
                ? [
                    {
                      label: "Start live Threads",
                      click: () => void readEndpoint().then((endpoint) => process.send(endpoint)),
                    },
                  ]
                : []),
              { type: "separator" },
              {
                label: "Reset demo…",
                click: () => {
                  const choice = dialog.showMessageBoxSync(window, {
                    type: "warning",
                    message: "Discard changes and reset this demo?",
                    detail: "Glass will reopen the original scenario with both controls off.",
                    buttons: ["Cancel", "Reset demo"],
                    defaultId: 0,
                    cancelId: 0,
                  })

                  if (choice === 1) reset()
                },
              },
            ]).popup({ window })
          })
        })
      }

      const showPaintedDashboard = async () => {
        try {
          const { dashboardPainted, demoSeeded, markDashboardPainted } =
            await import("./demoHome.ts")

          const endpoint = track("backend", readEndpoint())

          const seed = async () => {
            process.send(await endpoint)
            await demoSeeded(home)
          }

          const failure = await Promise.race([
            window.webContents.executeJavaScript("window.glass.backendFailure()"),
            Promise.all([
              endpoint,
              seeds && track("seeding", seed()),
              track("paint", window.webContents.executeJavaScript(dashboardPainted(scenario))),
            ]).then(() => null),
          ])

          if (finished) return

          if (failure) return fail(`${failure.message}. See ${failure.logFile}`)

          if (controls) {
            window.setOpacity(1)
            window.webContents.setBackgroundThrottling(true)
          }

          markDashboardPainted(home)

          finished = true
          clearTimeout(deadline)
          window.webContents.off("console-message", noteConsoleError)
        } catch (error) {
          fail(error)
        }
      }

      window.once("ready-to-show", () => {
        settled.readyToShow = sinceCreated()
        void showPaintedDashboard()
      })
    })
  })
}
