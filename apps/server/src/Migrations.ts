import { SqliteMigrator } from "@effect/sql-sqlite-node"
import baseline from "./migrations/0066_baseline"
import threadReceipts from "./migrations/0067_thread_receipts"
import subscriptionReplyAfter from "./migrations/0068_subscription_reply_after"

const migrations = {
  "0066_baseline": baseline,
  "0067_thread_receipts": threadReceipts,
  "0068_subscription_reply_after": subscriptionReplyAfter,
}

export const migrationLoader = SqliteMigrator.fromRecord(migrations)
