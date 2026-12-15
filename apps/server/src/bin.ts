import { enableCompileCache } from "node:module"

// WARNING: Demo homes and their temp folders are deleted, and launchers rebuild when the bundle's folder changes, so the cache sits beside that folder.
enableCompileCache(`${import.meta.dirname}-compile-cache`)

// WARNING: Node caches only what it compiles after enableCompileCache, so the backend loads behind a dynamic import.
await import("./backend")
