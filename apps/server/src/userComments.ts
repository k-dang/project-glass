import {
  type PullRequestEvent,
  type PullRequestRef,
  referenceKey,
  type UserCommentEvent,
} from "@glass/contracts"
import { DateTime, Duration, Effect, Predicate, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { warn } from "./diagnosticLog"

const CLOCK_DIFFERENCE = Duration.seconds(10)

const GITHUB_TIME_PRECISION = Duration.seconds(1)

const decodeFound = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ found: Schema.BooleanFromBit })]),
)

export const withoutAgentComments = Effect.map(SqlClient.SqlClient, (sql) => {
  const fromTheUser = (
    { pullRequest, postedAt }: typeof UserCommentEvent.Type,
    headBranch: string | null,
  ) => {
    const posted = DateTime.formatIso(postedAt)
    const startedBefore = DateTime.formatIso(DateTime.addDuration(postedAt, GITHUB_TIME_PRECISION))
    const endedBy = DateTime.formatIso(DateTime.subtractDuration(postedAt, CLOCK_DIFFERENCE))

    return sql`
      WITH following AS (
        SELECT subscriber, created_at FROM subscription
        WHERE source = 'github' AND subject_key = ${referenceKey(pullRequest)}
      ), agent AS (
        SELECT subscriber AS id FROM following
        UNION SELECT id FROM global_chat_session
        WHERE EXISTS (SELECT 1 FROM following JOIN global_chat g ON g.id = subscriber)
        UNION SELECT id FROM thread
        WHERE owner = ${pullRequest.owner} COLLATE NOCASE
          AND repo = ${pullRequest.repo} COLLATE NOCASE
          AND branch = ${headBranch}
        UNION SELECT thread_id FROM thread_pull_request
        WHERE owner = ${pullRequest.owner} AND repo = ${pullRequest.repo}
          AND number = ${pullRequest.number}
      )
      SELECT EXISTS (SELECT 1 FROM following WHERE created_at <= ${posted})
        AND NOT EXISTS (
          SELECT 1 FROM thread_turn
          WHERE thread_id IN (
              SELECT id FROM agent
              UNION SELECT id FROM thread WHERE side_chat_of IN (SELECT id FROM agent)
            )
            AND sent_at < ${startedBefore}
            AND (ended IS NULL OR json_extract(ended, '$.at') >= ${endedBy})
        ) AS found
    `.pipe(
      Effect.flatMap(decodeFound),
      Effect.map(([{ found }]) => found),
      Effect.catch((cause) =>
        warn("Couldn't tell whether the user wrote a comment", cause).pipe(Effect.as(false)),
      ),
    )
  }

  return (
    events: ReadonlyArray<PullRequestEvent>,
    headBranchOf: (pullRequest: PullRequestRef) => string | null,
  ) =>
    Effect.filter(
      events,
      (event) =>
        Predicate.isTagged(event, "UserComment")
          ? fromTheUser(event, headBranchOf(event.pullRequest))
          : Effect.succeed(true),
      { concurrency: 1 },
    )
})
