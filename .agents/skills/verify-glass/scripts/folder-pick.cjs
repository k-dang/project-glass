const { readFileSync, rmSync, writeFileSync } = require("node:fs")

const pickFile = process.env.VERIFY_GLASS_FOLDER_PICK

const takePick = () => {
  try {
    const path = readFileSync(pickFile, "utf8")
    rmSync(pickFile)
    return path
  } catch {
    return undefined
  }
}

if (process.type === "browser" && pickFile) {
  // Electron resolves require("electron") only once its own startup has run, after NODE_OPTIONS preloads.
  process.nextTick(() => {
    try {
      const { dialog } = require("electron")
      dialog.showOpenDialog = async () => {
        const path = takePick()
        if (path === undefined) {
          console.log("glass-verify: folder pick cancelled")
          return { canceled: true, filePaths: [] }
        }
        console.log(`glass-verify: folder pick answered ${path}`)
        return { canceled: false, filePaths: [path] }
      }
      writeFileSync(`${pickFile}.pid`, String(process.pid))
    } catch (error) {
      console.error("glass-verify: could not replace the folder picker", error)
    }
  })
}
