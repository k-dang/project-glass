import { SqliteMigrator } from "@effect/sql-sqlite-node"
import baseline from "./migrations/0066_baseline"
import threadReceipts from "./migrations/0067_thread_receipts"
import subscriptionReplyAfter from "./migrations/0068_subscription_reply_after"
import sideChats from "./migrations/0069_side_chats"
import replyNotesToQuotes from "./migrations/0070_reply_notes_to_quotes"
import threadsAloneSubscribe from "./migrations/0071_threads_alone_subscribe"
import removedFolder from "./migrations/0072_removed_folder"
import eventIdsStartAgain from "./migrations/0073_event_ids_start_again"
import queueByNodeId from "./migrations/0074_queue_by_node_id"
import globalChatJournal from "./migrations/0075_global_chat_journal"
import threadGroups from "./migrations/0076_thread_groups"
import lastMessageForNoReport from "./migrations/0077_last_message_for_no_report"
import leadColors from "./migrations/0078_lead_colors"
import leadThreads from "./migrations/0079_lead_threads"
import noReports from "./migrations/0080_no_reports"
import openQuestions from "./migrations/0081_open_questions"
import turnHarnessAndModel from "./migrations/0082_turn_harness_and_model"
import updateTurns from "./migrations/0083_update_turns"
import threadsFollowUntilReply from "./migrations/0084_threads_follow_until_reply"
import squadNotes from "./migrations/0085_squad_notes"

const migrations = {
  "0066_baseline": baseline,
  "0067_thread_receipts": threadReceipts,
  "0068_subscription_reply_after": subscriptionReplyAfter,
  "0069_side_chats": sideChats,
  "0070_reply_notes_to_quotes": replyNotesToQuotes,
  "0071_threads_alone_subscribe": threadsAloneSubscribe,
  "0072_removed_folder": removedFolder,
  "0073_event_ids_start_again": eventIdsStartAgain,
  "0074_queue_by_node_id": queueByNodeId,
  "0075_global_chat_journal": globalChatJournal,
  "0076_thread_groups": threadGroups,
  "0077_last_message_for_no_report": lastMessageForNoReport,
  "0078_lead_colors": leadColors,
  "0079_lead_threads": leadThreads,
  "0080_no_reports": noReports,
  "0081_open_questions": openQuestions,
  "0082_turn_harness_and_model": turnHarnessAndModel,
  "0083_update_turns": updateTurns,
  "0084_threads_follow_until_reply": threadsFollowUntilReply,
  "0085_squad_notes": squadNotes,
}

export const migrationLoader = SqliteMigrator.fromRecord(migrations)
