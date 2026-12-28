import { enableCompileCache } from "node:module"

const besideBundle = `${import.meta.dirname}-compile-cache`

enableCompileCache(besideBundle)

// WARNING: Electron's fs treats .asar files as folders, which breaks deleting worktrees.
Object.assign(process, { noAsar: true })

await import("./backend")
