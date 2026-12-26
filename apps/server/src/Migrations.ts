import { SqliteMigrator } from "@effect/sql-sqlite-node"
import baseline from "./migrations/0066_baseline"
import threadReceipts from "./migrations/0067_thread_receipts"

const migrations = {
  "0066_baseline": baseline,
  "0067_thread_receipts": threadReceipts,
}

export const migrationLoader = SqliteMigrator.fromRecord(migrations)
