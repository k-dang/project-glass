const scenario = process.env.GLASS_DEMO_WINDOW

const permission = scenario === "permission"

const controls = process.env.GLASS_DEMO_CONTROLS === "1"

delete process.env.GLASS_DEMO_WINDOW

delete process.env.GLASS_DEMO_CONTROLS

// WARNING: The renderer can paint its shell before the first Inbox, Queue and To-dos arrive.
const dashboardPainted = `new Promise((resolve) => {
  const check = () => {
    if (${permission}) {
      const threads = document.querySelector('a[aria-label="Threads"]')
      if (!threads?.textContent.includes("In your Inbox")) return
    } else {
      const queue = document.querySelector('ol[aria-label="Queue"]')
      if (!queue?.textContent.includes("Agent review ready")) return
      if (!document.querySelector('ul[aria-label="Open to-dos"] > li')) return
    }
    observer.disconnect()
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  }
  const observer = new MutationObserver(check)
  observer.observe(document, { subtree: true, childList: true, characterData: true })
  check()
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
      if (controls) {
        window.webContents.on("before-input-event", (event, input) => {
          const modifier = process.platform === "darwin" ? input.meta : input.control

          if (input.type !== "keyDown" || !modifier || !input.shift || input.code !== "KeyD") return
          event.preventDefault()

          if (input.isAutoRepeat) return

          void import("./demoControls.ts").then(({ demoControls }) => {
            const { offline, held } = demoControls(home)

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
                label: "Hold model responses",
                type: "checkbox",
                checked: held.active(),
                click: (item) => held.set(item.checked),
              },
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

                  if (choice === 1) process.send("reset", () => app.quit())
                },
              },
            ]).popup({ window })
          })
        })
      }

      if (!scenario) return
      const show = window.show.bind(window)

      const showWhenReady = async () => {
        try {
          const { demoSeeded, markDemoVisible } = await import("./demoHome.ts")

          const failure = await Promise.race([
            window.webContents.executeJavaScript("window.glass.backendFailure()"),
            Promise.all([
              window.webContents
                .executeJavaScript("window.glass.backendEndpoint()")
                .then((endpoint) =>
                  process.send(endpoint, () => {
                    if (!controls) process.disconnect()
                  }),
                ),
              demoSeeded(home),
              window.webContents.executeJavaScript(dashboardPainted),
            ]).then(() => null),
          ])

          if (failure) throw new Error(`${failure.message}. See ${failure.logFile}`)

          window.show = show
          show()
          markDemoVisible(home)
        } catch (error) {
          console.error("[dev] Could not show the demo Dashboard", error)
          app.exit(1)
        }
      }

      window.show = () => {
        void showWhenReady()
      }
    })
  })
}
