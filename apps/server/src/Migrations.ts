import { SqliteMigrator } from "@effect/sql-sqlite-node"
import baseline from "./migrations/0066_baseline"
import threadReceipts from "./migrations/0067_thread_receipts"
import subscriptionReplyAfter from "./migrations/0068_subscription_reply_after"
import sideChats from "./migrations/0069_side_chats"

const migrations = {
  "0066_baseline": baseline,
  "0067_thread_receipts": threadReceipts,
  "0068_subscription_reply_after": subscriptionReplyAfter,
  "0069_side_chats": sideChats,
}

export const migrationLoader = SqliteMigrator.fromRecord(migrations)
