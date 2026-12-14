const scenario = process.env.GLASS_DEMO_WINDOW

const seeds = process.env.GLASS_DEMO_SEED === "1"

const controls = process.env.GLASS_DEMO_CONTROLS

delete process.env.GLASS_DEMO_WINDOW

delete process.env.GLASS_DEMO_SEED

delete process.env.GLASS_DEMO_CONTROLS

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
      const sendEndpoint = async () =>
        process.send(
          await window.webContents.executeJavaScript("window.glass.backendEndpoint()"),
          () => {
            if (!controls) process.disconnect()
          },
        )

      if (controls) {
        // WARNING: Chromium draws hidden windows at 1 fps, so the wait for a painted Dashboard would take seconds. The window shows transparent until then; verify launches stay transparent through apps/desktop/e2e/background.cjs.
        window.setOpacity(0)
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
                ? [{ label: "Start live Threads", click: () => void sendEndpoint() }]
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

          const seed = async () => {
            if (!seeds) return

            await sendEndpoint()
            await demoSeeded(home)
          }

          const failure = await Promise.race([
            window.webContents.executeJavaScript("window.glass.backendFailure()"),
            Promise.all([
              seed(),
              window.webContents.executeJavaScript(dashboardPainted(scenario)),
            ]).then(() => null),
          ])

          if (failure) throw new Error(`${failure.message}. See ${failure.logFile}`)

          if (controls) window.setOpacity(1)
          markDashboardPainted(home)
        } catch (error) {
          console.error("[dev] Could not show the demo Dashboard", error)
          app.exit(1)
        }
      }

      window.once("ready-to-show", () => void showPaintedDashboard())
    })
  })
}
