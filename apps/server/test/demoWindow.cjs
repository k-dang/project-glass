const install = require("../../../scripts/electronPreload.cjs")

const phase = process.env.GLASS_DEMO_WINDOW

const scenario = phase === "reconnect" ? undefined : phase

const controls = process.env.GLASS_DEMO_CONTROLS

const seeds = scenario === "permission" && controls !== undefined

delete process.env.GLASS_DEMO_WINDOW

delete process.env.GLASS_DEMO_CONTROLS

const PAINT_DEADLINE_SECONDS = 30

const RENDERER_STATE = `({
  readyState: document.readyState,
  visibilityState: document.visibilityState,
  busy: document.querySelectorAll('[aria-busy]:not([aria-busy="false"])').length,
  text: document.body?.innerText.slice(0, 4000) ?? null,
})`

if (phase)
  install(({ app, dialog, Menu }) => {
    const home = process.env.GLASS_HOME
    app.once("browser-window-created", (_, window) => {
      const created = performance.now()
      const sinceCreated = () => Math.round(performance.now() - created)

      const settled = {
        readyToShow: null,
        backend: null,
        ...(seeds && { seeding: null }),
        loaded: null,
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

      const show = window.show

      if (controls) {
        window.webContents.setBackgroundThrottling(false)
        window.show = () => {}

        const reset = () => process.send("reset", () => app.quit())

        process.on("message", (message) => {
          if (message === "reset") reset()
        })

        const { demoControls } = require("./demoControls.ts")
        const { offline, comment, push, held } = demoControls(home)

        const toggles = [
          { label: "GitHub API offline", control: offline },
          { label: "Hold model responses", control: held },
        ]

        const showActive = () =>
          window.webContents.send(
            "demo-controls-active",
            toggles.flatMap(({ label, control }) => (control.active() ? [label] : [])),
          )

        window.webContents.session.registerPreloadScript({
          type: "frame",
          filePath: require.resolve("./demoButton.cjs"),
        })
        window.webContents.on("dom-ready", showActive)
        window.webContents.ipc.on("demo-controls-open", (_event, { x, y }) => {
          Menu.buildFromTemplate([
            ...toggles.map(({ label, control }) => ({
              label,
              type: "checkbox",
              checked: control.active(),
              click: (item) => {
                control.set(item.checked)
                showActive()
              },
            })),
            { type: "separator" },
            { label: "Queue comment on Rate-limit the public API", click: comment.queue },
            { label: "Queue a push to Rate-limit the public API", click: push.queue },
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
          ]).popup({ window, x, y })
        })
      }

      const showPaintedDashboard = async () => {
        try {
          const { dashboardLoaded, demoSeeded, framePainted, markDashboardPainted } =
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
              track("loaded", window.webContents.executeJavaScript(dashboardLoaded(scenario))),
            ]).then(() => null),
          ])

          if (finished) return

          if (failure) return fail(`${failure.message}. See ${failure.logFile}`)

          // WARNING: Chromium draws a hidden window once a second, so show it before waiting for a frame.
          if (controls) {
            window.show = show
            window.showInactive()
          }

          await track("paint", window.webContents.executeJavaScript(framePainted))

          if (controls) window.webContents.setBackgroundThrottling(true)

          if (finished) return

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
