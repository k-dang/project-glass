import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, Layer } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TestProject } from "vite-plus/test/node"
import { databaseFile, DatabaseLive } from "../src/Database"
import { testConfig } from "./testServer"

declare module "vitest" {
  export interface ProvidedContext {
    readonly migratedDatabase: string
  }
}

export default async function migratedDatabase(project: TestProject) {
  const home = mkdtempSync(join(tmpdir(), "glass-desktop-migrated-"))

  await Effect.runPromise(
    Effect.scoped(
      Layer.build(
        DatabaseLive.pipe(
          Layer.provide(testConfig({ GLASS_TOKEN: "desktop-test-token", GLASS_HOME: home })),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  )

  project.provide("migratedDatabase", databaseFile(join(home, ".project-glass")))

  return () => rmSync(home, { recursive: true, force: true })
}
