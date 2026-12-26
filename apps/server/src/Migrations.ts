import { SqliteMigrator } from "@effect/sql-sqlite-node"
import baseline from "./migrations/0001_baseline"
import agentReviewHotspots from "./migrations/0002_agent_review_hotspots"
import agentReviewDone from "./migrations/0003_agent_review_done"
import outsideAgent from "./migrations/0004_outside_agent"
import conversationStartedWork from "./migrations/0005_conversation_started_work"
import turnSeen from "./migrations/0006_turn_seen"
import workReports from "./migrations/0007_work_reports"
import pastGlobalConversations from "./migrations/0008_past_global_conversations"
import globalConversationUpdates from "./migrations/0009_global_conversation_updates"
import toDoImages from "./migrations/0010_to_do_images"
import mermaidTourDiagrams from "./migrations/0011_mermaid_tour_diagrams"
import conversations from "./migrations/0012_conversations"
import journalHost from "./migrations/0013_journal_host"
import conversationBranch from "./migrations/0014_conversation_branch"
import feedbackNotes from "./migrations/0015_feedback_notes"
import turnRetriesDelivery from "./migrations/0016_turn_retries_delivery"
import startedWork from "./migrations/0017_started_work"
import conversationKeptGoing from "./migrations/0018_conversation_kept_going"
import globalChatSessions from "./migrations/0019_global_chat_sessions"
import pageNotes from "./migrations/0020_page_notes"
import conversationToDos from "./migrations/0021_conversation_to_dos"
import reviewThreadReplies from "./migrations/0022_review_thread_replies"
import threads from "./migrations/0023_threads"
import pageLocations from "./migrations/0024_page_locations"
import journalTurn from "./migrations/0025_journal_turn"
import visualizations from "./migrations/0026_visualizations"
import dropFeedbackNoteStaged from "./migrations/0027_drop_feedback_note_staged"
import agentReviewSession from "./migrations/0028_agent_review_session"
import agentReviewTurns from "./migrations/0030_agent_review_turns"
import events from "./migrations/0031_events"
import subscriptions from "./migrations/0032_subscriptions"
import unpromptedTurns from "./migrations/0033_unprompted_turns"
import subscriptionSubscriber from "./migrations/0034_subscription_subscriber"
import startedWorkEvents from "./migrations/0035_started_work_events"
import pullRequestJobs from "./migrations/0036_pull_request_jobs"
import subscriptionDueAfter from "./migrations/0037_subscription_due_after"
import leads from "./migrations/0038_leads"
import threadRemoving from "./migrations/0039_thread_removing"
import threadBranchNaming from "./migrations/0040_thread_branch_naming"
import turnPhase from "./migrations/0041_turn_phase"
import issues from "./migrations/0042_issues"
import leadNotes from "./migrations/0043_lead_notes"
import sandboxReplacingHost from "./migrations/0044_sandbox_replacing_host"
import leadNoteVersion from "./migrations/0045_lead_note_version"
import turnHostEnded from "./migrations/0046_turn_host_ended"
import threadReports from "./migrations/0047_thread_reports"
import threadSettledAt from "./migrations/0048_thread_settled_at"
import unattachedPictures from "./migrations/0049_unattached_pictures"
import userInstructions from "./migrations/0050_user_instructions"
import piPermissionMode from "./migrations/0051_pi_permission_mode"
import subscriptionUserComments from "./migrations/0052_subscription_user_comments"
import threadSubscribedThrough from "./migrations/0053_thread_subscribed_through"
import threadCleanup from "./migrations/0054_thread_cleanup"
import removeSkillPacks from "./migrations/0055_remove_skill_packs"
import threadWithoutRepository from "./migrations/0056_thread_without_repository"
import threadPullRequests from "./migrations/0057_thread_pull_requests"
import issuePullRequests from "./migrations/0058_issue_pull_requests"
import dropOpenedPullRequestSubscriptions from "./migrations/0059_drop_opened_pull_request_subscriptions"
import worktreeSetup from "./migrations/0060_worktree_setup"
import unlinkStarters from "./migrations/0061_unlink_starters"
import issuesWithoutMerge from "./migrations/0062_issues_without_merge"
import localFolders from "./migrations/0063_local_folders"
import dropChecksPassed from "./migrations/0064_drop_checks_passed"
import readyMergeFinishesIssue from "./migrations/0065_ready_merge_finishes_issue"
import threadReceipts from "./migrations/0067_thread_receipts"
import dropUnusedColumns from "./migrations/0066_drop_unused_columns"

const migrations = {
  "0001_baseline": baseline,
  "0002_agent_review_hotspots": agentReviewHotspots,
  "0003_agent_review_done": agentReviewDone,
  "0004_outside_agent": outsideAgent,
  "0005_conversation_started_work": conversationStartedWork,
  "0006_turn_seen": turnSeen,
  "0007_work_reports": workReports,
  "0008_past_global_conversations": pastGlobalConversations,
  "0009_global_conversation_updates": globalConversationUpdates,
  "0010_to_do_images": toDoImages,
  "0011_mermaid_tour_diagrams": mermaidTourDiagrams,
  "0012_conversations": conversations,
  "0013_journal_host": journalHost,
  "0014_conversation_branch": conversationBranch,
  "0015_feedback_notes": feedbackNotes,
  "0016_turn_retries_delivery": turnRetriesDelivery,
  "0017_started_work": startedWork,
  "0018_conversation_kept_going": conversationKeptGoing,
  "0019_global_chat_sessions": globalChatSessions,
  "0020_page_notes": pageNotes,
  "0021_conversation_to_dos": conversationToDos,
  "0022_review_thread_replies": reviewThreadReplies,
  "0023_threads": threads,
  "0024_page_locations": pageLocations,
  "0025_journal_turn": journalTurn,
  "0026_visualizations": visualizations,
  "0027_drop_feedback_note_staged": dropFeedbackNoteStaged,
  "0028_agent_review_session": agentReviewSession,
  "0030_agent_review_turns": agentReviewTurns,
  "0031_events": events,
  "0032_subscriptions": subscriptions,
  "0033_unprompted_turns": unpromptedTurns,
  "0034_subscription_subscriber": subscriptionSubscriber,
  "0035_started_work_events": startedWorkEvents,
  "0036_pull_request_jobs": pullRequestJobs,
  "0037_subscription_due_after": subscriptionDueAfter,
  "0038_leads": leads,
  "0039_thread_removing": threadRemoving,
  "0040_thread_branch_naming": threadBranchNaming,
  "0041_turn_phase": turnPhase,
  "0042_issues": issues,
  "0043_lead_notes": leadNotes,
  "0044_sandbox_replacing_host": sandboxReplacingHost,
  "0045_lead_note_version": leadNoteVersion,
  "0046_turn_host_ended": turnHostEnded,
  "0047_thread_reports": threadReports,
  "0048_thread_settled_at": threadSettledAt,
  "0049_unattached_pictures": unattachedPictures,
  "0050_user_instructions": userInstructions,
  "0051_pi_permission_mode": piPermissionMode,
  "0052_subscription_user_comments": subscriptionUserComments,
  "0053_thread_subscribed_through": threadSubscribedThrough,
  "0054_thread_cleanup": threadCleanup,
  "0055_remove_skill_packs": removeSkillPacks,
  "0056_thread_without_repository": threadWithoutRepository,
  "0057_thread_pull_requests": threadPullRequests,
  "0058_issue_pull_requests": issuePullRequests,
  "0059_drop_opened_pull_request_subscriptions": dropOpenedPullRequestSubscriptions,
  "0060_worktree_setup": worktreeSetup,
  "0061_unlink_starters": unlinkStarters,
  "0062_issues_without_merge": issuesWithoutMerge,
  "0063_local_folders": localFolders,
  "0064_drop_checks_passed": dropChecksPassed,
  "0065_ready_merge_finishes_issue": readyMergeFinishesIssue,
  "0066_drop_unused_columns": dropUnusedColumns,
  "0067_thread_receipts": threadReceipts,
}

export const migrationLoader = SqliteMigrator.fromRecord(migrations)
