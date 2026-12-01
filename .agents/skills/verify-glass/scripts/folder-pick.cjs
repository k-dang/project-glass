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
      const showOpenDialog = dialog.showOpenDialog
      dialog.showOpenDialog = async (...args) => {
        if (!args.at(-1)?.properties?.includes("openDirectory")) return showOpenDialog.apply(dialog, args)
        const path = takePick()
        console.log(`glass-verify: folder pick ${path === undefined ? "cancelled" : `answered ${path}`}`)
        return path === undefined ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [path] }
      }
      writeFileSync(`${pickFile}.pid`, String(process.pid))
    } catch (error) {
      console.error("glass-verify: could not replace the folder picker", error)
    }
  })
}
