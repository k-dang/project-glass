import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { Effect, Layer } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TestProject } from "vite-plus/test/node"
import { migrationLoader } from "../src/Migrations"

declare module "vitest" {
  export interface ProvidedContext {
    readonly migratedDatabase: string
  }
}

export default async function migratedDatabase(project: TestProject) {
  const home = mkdtempSync(join(tmpdir(), "glass-migrated-"))
  const filename = join(home, "glass.db")

  await Effect.runPromise(
    Effect.scoped(
      Layer.build(
        SqliteMigrator.layer({ loader: migrationLoader }).pipe(
          Layer.provide(SqliteClient.layer({ filename })),
        ),
      ),
    ),
  )

  project.provide("migratedDatabase", filename)

  return () => rmSync(home, { recursive: true, force: true })
}
