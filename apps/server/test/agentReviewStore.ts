import { AgentReview, type PullRequestRef, TourFailure } from "@glass/contracts"
import { DateTime, Effect, Schema } from "effect"
import { SqlClient } from "effect/sql"

const encodeHotspots = Schema.encodeSync(Schema.fromJsonString(AgentReview.fields.hotspots))

const encodeLowAttention = Schema.encodeSync(Schema.fromJsonString(AgentReview.fields.lowAttention))

export const seedAgentReview = (pullRequest: PullRequestRef, review: AgentReview) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO agent_reviews ${sql.insert({
        owner: pullRequest.owner,
        repo: pullRequest.repo,
        number: pullRequest.number,
        base: review.revision.base,
        head: review.revision.head,
        written_at: DateTime.formatIso(review.writtenAt),
        markdown: review.markdown,
        hotspots: encodeHotspots(review.hotspots),
        low_attention: encodeLowAttention(review.lowAttention),
        thread_id: review.threadId,
      })}`,
  )

const encodeTourFailure = Schema.encodeSync(Schema.fromJsonString(TourFailure))

export const seedPullRequestJob = (
  kind: "tour" | "agent-review",
  pullRequest: PullRequestRef,
  job:
    | { readonly status: "finished" }
    | { readonly status: "failed"; readonly failure: TourFailure },
) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO pull_request_job ${sql.insert({
        kind,
        owner: pullRequest.owner,
        repo: pullRequest.repo,
        number: pullRequest.number,
        status: job.status,
        failure: job.status === "failed" ? encodeTourFailure(job.failure) : null,
      })}`,
  )
