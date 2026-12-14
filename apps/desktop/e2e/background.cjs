const { app } = require("electron")

if (process.platform === "darwin") {
  // WARNING: Electron still activates on macOS unless the activation policy is set at every launch stage.
  const prohibit = () => app.setActivationPolicy("prohibited")

  prohibit()
  app.on("will-finish-launching", prohibit)
  app.on("ready", prohibit)
}

// WARNING: Chromium on Windows slows the drawing of a covered or minimized window, so each screenshot of it waits seconds.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion")

app.commandLine.appendSwitch("disable-backgrounding-occluded-windows")

if (!process.env.CI) {
  app.focus = () => {}

  // WARNING: Chromium draws hidden windows at 1 fps and each automated click or screenshot waits on frames, so windows show transparent instead, even past the dev:fake reveal in apps/server/test/demoWindow.cjs.
  app.on("browser-window-created", (_event, window) => {
    window.focus = () => {}

    if (process.platform === "linux") {
      window.show = window.showInactive = () => {}

      return
    }

    window.setOpacity(0)
    window.setIgnoreMouseEvents(true)
    window.setOpacity = () => {}

    window.show = window.showInactive.bind(window)
  })
}
