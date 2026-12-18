module.exports = (install) => {
  try {
    install(require("electron"))
  } catch (error) {
    console.error("Could not initialize the Electron preload", error)
    process.exit(1)
  }
}
