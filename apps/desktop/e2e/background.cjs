const install = require("../../../scripts/electronPreload.cjs")

install(({ app }) => {
  if (process.platform === "darwin") {
    const prohibit = () => app.setActivationPolicy("prohibited")

    prohibit()
    app.on("will-finish-launching", prohibit)
    app.on("ready", prohibit)
  }

  app.focus = () => {}

  app.on("browser-window-created", (_event, window) => {
    window.focus = () => {}

    if (process.platform === "linux") {
      window.show = window.showInactive = () => {}

      return
    }

    window.setOpacity(0)
    window.setIgnoreMouseEvents(true)
    window.show = window.showInactive.bind(window)
  })
})
