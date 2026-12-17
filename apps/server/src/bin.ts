import { enableCompileCache } from "node:module"

const besideBundle = `${import.meta.dirname}-compile-cache`

enableCompileCache(besideBundle)

await import("./backend")
