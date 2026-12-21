import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import { inject } from "vite-plus/test"
import { databaseFile } from "../src/Database"

export const useMigratedDatabase = (dataDirectory: string) => {
  const database = databaseFile(dataDirectory)

  if (existsSync(database)) return
  mkdirSync(dataDirectory, { recursive: true })
  copyFileSync(inject("migratedDatabase"), database)
}
