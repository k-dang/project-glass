import { enableCompileCache } from "node:module"

const besideBundle = `${import.meta.dirname}-compile-cache`

enableCompileCache(besideBundle)

Object.assign(process, { noAsar: true })

await import("./backend")
