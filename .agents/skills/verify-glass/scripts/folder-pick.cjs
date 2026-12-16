const { existsSync, readFileSync, rmSync, writeFileSync } = require("node:fs")

const pickFile = process.env.VERIFY_GLASS_FOLDER_PICK

delete process.env.VERIFY_GLASS_FOLDER_PICK

const takePick = () => {
  if (!existsSync(pickFile)) return undefined
  const path = readFileSync(pickFile, "utf8")
  rmSync(pickFile)

  return path
}

if (pickFile) {
  // WARNING: Electron resolves require("electron") only once its own startup has run, after NODE_OPTIONS preloads.
  process.nextTick(() => {
    // WARNING: An uncaught error here leaves Electron running with no window, which launch can't report.
    try {
      const { app, dialog } = require("electron")
      // WARNING: An in-app relaunch also emits quit, before the replacement opens its debugging port.
      const relaunch = app.relaunch.bind(app)

      const recordQuit = () => {
        try {
          writeFileSync(`${pickFile}.quit`, String(process.pid))
        } catch (error) {
          console.error("glass-verify: could not record Electron quit", error)
        }
      }

      app.once("quit", recordQuit)
      app.relaunch = (...args) => {
        app.removeListener("quit", recordQuit)
        process.env.VERIFY_GLASS_FOLDER_PICK = pickFile

        return relaunch(...args)
      }

      dialog.showOpenDialog = async () => {
        const path = takePick()

        if (path === undefined) {
          console.log("glass-verify: folder pick cancelled")

          return { canceled: true, filePaths: [] }
        }

        console.log("glass-verify: folder pick answered", path)

        return { canceled: false, filePaths: [path] }
      }

      writeFileSync(`${pickFile}.pid`, String(process.pid))
    } catch (error) {
      console.error("glass-verify: could not replace the folder picker", error)
    }
  })
}
