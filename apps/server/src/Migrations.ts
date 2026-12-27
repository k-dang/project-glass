import { SqliteMigrator } from "@effect/sql-sqlite-node"
import baseline from "./migrations/0066_baseline"
import threadReceipts from "./migrations/0067_thread_receipts"
import subscriptionUntilReply from "./migrations/0068_subscription_until_reply"

const migrations = {
  "0066_baseline": baseline,
  "0067_thread_receipts": threadReceipts,
  "0068_subscription_until_reply": subscriptionUntilReply,
}

export const migrationLoader = SqliteMigrator.fromRecord(migrations)
