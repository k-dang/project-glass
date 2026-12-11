import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import {
  Activity,
  AgentReview,
  type FollowedRepository,
  type Issue,
  IssueStanding,
  type Note,
  type PullRequestRef,
  Report,
  ResumableDestination,
  type Revision,
  type Subscription,
  SubscriptionSubject,
  subjectKey,
  type Thread,
  type Tour,
  TourFailure,
} from "@glass/contracts"
import { fetch } from "@effect/platform-node/Undici"
import { Context, DateTime, Effect, Layer, References, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { SqlClient } from "effect/sql"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { mkdtemp, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type HostEvent, ReviewBrief } from "../src/agentHost/protocol"
import { databaseFile, DatabaseLive } from "../src/Database"
import { reviewColumns } from "../src/reviewHosting"
import { RecordJson, type SandboxRecord } from "../src/sandboxRecord"
import type { serve } from "../src/server"
import { SettingsStore } from "../src/SettingsStore"
import { Transcripts } from "../src/Transcripts"
import { type FakeGitHub as StartedFakeGitHub, startFakeGitHub } from "./fakeGitHub"
import { VIEWER } from "./fakePullRequest"
import { removeGlassHome } from "./glassHome"
import { testConfig, testServer } from "./testServer"

export type SeedServices =
  | SqlClient.SqlClient
  | Transcripts
  | SettingsStore
  | GlassHome
  | FakeGitHub

export class FakeGitHub extends Context.Service<FakeGitHub, StartedFakeGitHub>()(
  "@glass/server/test/FakeGitHub",
) {}

export class GlassHome extends Context.Service<GlassHome, { readonly directory: string }>()(
  "@glass/server/test/GlassHome",
) {}

export interface RendererBackendSeed {
  readonly agentRunners?: Parameters<typeof serve>[0]
  readonly git?: boolean
  readonly seed?: Effect.Effect<unknown, unknown, SeedServices>
}

const encodeBrief = Schema.encodeSync(Schema.fromJsonString(ReviewBrief))

const emptyBrief: ReviewBrief = { instructions: "", diffLines: { old: {}, new: {} } }

export const seedThreads = (threads: ReadonlyArray<Thread>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const { directory } = yield* GlassHome

    for (const thread of threads) {
      const folder = join(directory, "checkouts", thread.id)
      mkdirSync(folder, { recursive: true })

      yield* sql`INSERT INTO thread ${sql.insert({
        id: thread.id,
        name: thread.name,
        sandbox_provider: "providerId" in thread.place ? thread.place.providerId : null,
        owner: thread.repository.owner,
        repo: thread.repository.repo,
        base_branch: thread.baseBranch,
        branch: thread.branch,
        harness: thread.harness,
        model: thread.model,
        effort: thread.effort,
        permission_mode: thread.permissionMode,
        local_skills: thread.localSkills ? 1 : 0,
        folder,
        created_at: DateTime.formatIso(thread.createdAt),
        kept_going_at: DateTime.formatIso(thread.createdAt),
        started_by: thread.startedBy,
        issue: thread.issue,
        review_brief: thread.forReview ? encodeBrief(emptyBrief) : null,
      })}`

      if (thread.lead !== null)
        yield* sql`INSERT INTO lead ${sql.insert({ thread_id: thread.id, mark: thread.lead.mark })}`
    }
  })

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

export const seedTour = (
  pullRequest: PullRequestRef,
  {
    revision,
    writtenAt,
    intent,
    diagram = null,
    beforeAfter = null,
    chapters,
    everythingElse,
  }: Tour,
) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO tours ${sql.insert({
        owner: pullRequest.owner,
        repo: pullRequest.repo,
        number: pullRequest.number,
        base: revision.base,
        head: revision.head,
        written_at: DateTime.formatIso(writtenAt),
        content: JSON.stringify({ intent, diagram, beforeAfter, chapters, everythingElse }),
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

const encodeStanding = Schema.encodeSync(Schema.fromJsonString(IssueStanding))

export const seedIssues = (issues: ReadonlyArray<Issue>) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(
      issues,
      (issue) =>
        sql`INSERT INTO issue ${sql.insert({
          lead_id: issue.leadId,
          number: issue.number,
          title: issue.title,
          description: issue.description,
          standing: encodeStanding(issue.standing),
          changed_at: DateTime.formatIso(issue.changedAt),
        })}`,
      { discard: true },
    ),
  )

const encodeSubject = Schema.encodeSync(Schema.fromJsonString(SubscriptionSubject))

export const seedSubscriptions = (
  subscriptions: ReadonlyArray<Subscription>,
  { createdAt, dueAfter }: { readonly createdAt: DateTime.Utc; readonly dueAfter: DateTime.Utc },
) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(
      subscriptions,
      (subscription, index) =>
        sql`INSERT INTO subscription ${sql.insert({
          id: subscription.id,
          subscriber: subscription.subscriber,
          source: subscription.source,
          subject: encodeSubject(subscription.subject),
          subject_key: subjectKey(subscription.subject),
          kinds: JSON.stringify(subscription.kinds),
          note: subscription.note,
          delivered_through: 0,
          due_after: subscription.source === "clock" ? DateTime.formatIso(dueAfter) : null,
          created_at: DateTime.formatIso(DateTime.add(createdAt, { minutes: index })),
        })}`,
      { discard: true },
    ),
  )

export const seedTranscript = (threadId: string, events: ReadonlyArray<HostEvent>) =>
  Effect.flatMap(Transcripts, (transcripts) => transcripts.save(threadId, events))

const encodeActivity = Schema.encodeSync(Schema.fromJsonString(Activity))

export const seedActivity = (occurredAt: Date, activity: Activity) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO activity ${sql.insert({
        kind: activity._tag,
        payload: encodeActivity(activity),
        occurred_at: occurredAt.toISOString(),
        login: VIEWER.login,
      })}`,
  )

export const seedGlobalChat = (id: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`INSERT INTO global_chat ${sql.insert({ id, model: null, effort: null })}`,
  )

export const seedGlobalChatSession = (
  id: string,
  {
    startedAt,
    endedAt,
  }: { readonly startedAt: DateTime.Utc; readonly endedAt: DateTime.Utc | null },
) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO global_chat_session ${sql.insert({
        id,
        started_at: DateTime.formatIso(startedAt),
        ended_at: endedAt === null ? null : DateTime.formatIso(endedAt),
      })}`,
  )

export const seedLeadNotes = (leadId: string, notes: ReadonlyArray<Note>) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(
      notes,
      (note) =>
        sql`INSERT INTO lead_note ${sql.insert({
          lead_id: leadId,
          name: note.name,
          text: note.text,
          changed_by: note.changedBy,
          changed_at: DateTime.formatIso(note.changedAt),
          version: note.version,
        })}`,
      { discard: true },
    ),
  )

const encodeDestination = Schema.encodeSync(Schema.fromJsonString(ResumableDestination))

export const seedSavedPlaces = (destinations: ReadonlyArray<ResumableDestination>) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(
      destinations,
      (destination) =>
        sql`INSERT INTO saved_place ${sql.insert({
          area: destination.area,
          destination: encodeDestination(destination),
          saved_at: "2026-10-25T18:30:00Z",
        })}`,
      { discard: true },
    ),
  )

export const seedThreadHead = (
  threadId: string,
  head: { readonly commit: string; readonly changed: boolean },
) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`UPDATE thread SET ${sql.update({ head: head.commit, changed: head.changed ? 1 : 0 })} WHERE id = ${threadId}`,
  )

const encodeReport = Schema.encodeSync(Schema.fromJsonString(Report))

export const seedReport = (threadId: string, report: Report) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO thread_report ${sql.insert({ thread_id: threadId, report: encodeReport(report) })}`,
  )

export const seedSettledThreads = (threadIds: ReadonlyArray<string>, settledAt: DateTime.Utc) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`UPDATE thread SET settled_at = ${DateTime.formatIso(settledAt)} WHERE id IN ${sql.in(threadIds)}`,
  )

export const seedFailedRemoval = (threadId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`UPDATE thread SET removing = 1, folder = ${"\0"} WHERE id = ${threadId}`,
  )

const encodeSandboxRecord = Schema.encodeSync(RecordJson)

export const seedSandboxRecord = (threadId: string, record: SandboxRecord) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`UPDATE thread SET sandbox = ${encodeSandboxRecord(record)} WHERE id = ${threadId}`,
  )

export const seedReviewedRevision = (
  threadId: string,
  pullRequest: PullRequestRef,
  revision: Revision,
) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`UPDATE thread SET ${sql.update(reviewColumns(emptyBrief, { pullRequest, revision }))} WHERE id = ${threadId}`,
  )

export const seedFollowedRepositories = (repositories: ReadonlyArray<FollowedRepository>) =>
  Effect.flatMap(SettingsStore, (settings) =>
    settings.update((current) => ({ ...current, followedRepositories: repositories })),
  )

let migrated: Promise<string> | undefined

const migratedDatabase = () =>
  (migrated ??= Effect.runPromise(
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "glass-desktop-migrated-"))
      process.once("exit", () => rmSync(home, { recursive: true, force: true }))

      yield* Effect.scoped(
        Layer.build(
          DatabaseLive.pipe(
            Layer.provide(testConfig({ GLASS_TOKEN: "desktop-test-token", GLASS_HOME: home })),
            Layer.provide(NodeServices.layer),
          ),
        ),
      )

      return databaseFile(join(home, ".project-glass"))
    }),
  ))

export const rendererBackend = ({ agentRunners, git = false, seed }: RendererBackendSeed = {}) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const home = yield* Effect.acquireRelease(
        Effect.promise(() =>
          mkdtemp(join(tmpdir(), "glass-desktop-test-")).then((made) => realpath(made)),
        ),
        (directory) => Effect.promise(() => removeGlassHome(directory)),
      )

      const template = yield* Effect.promise(migratedDatabase)
      const dataDirectory = join(home, ".project-glass")
      mkdirSync(dataDirectory)
      copyFileSync(template, databaseFile(dataDirectory))

      const github = yield* startFakeGitHub({ git })

      const configured = Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(References.MinimumLogLevel, "Error"),
        // SAFETY: Undici's fetch is the implementation behind Node's global fetch, which this type describes.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions
        Layer.succeed(FetchHttpClient.Fetch, fetch as unknown as typeof globalThis.fetch),
      ).pipe(
        Layer.provideMerge(
          testConfig({
            GLASS_TOKEN: "desktop-test-token",
            GLASS_HOME: home,
            GLASS_AGENT_HOST_BUNDLE: join(home, "no-agent-host.mjs"),
            GLASS_GIT_REMOTE: git ? github.gitUrl : join(home, "no-git-remote"),
            GH_TOKEN: VIEWER.token,
            GLASS_GITHUB_API_URL: github.url,
          }),
        ),
      )

      if (seed !== undefined)
        yield* seed.pipe(
          Effect.orDie,
          Effect.provideService(GlassHome, { directory: home }),
          Effect.provideService(FakeGitHub, github),
          Effect.provide(
            Layer.mergeAll(Transcripts.layer, SettingsStore.layer).pipe(
              Layer.provideMerge(DatabaseLive),
              Layer.provide(configured),
            ),
          ),
        )

      const served = yield* Layer.build(testServer(agentRunners).pipe(Layer.provide(configured)))

      return served.pipe(
        Context.add(FakeGitHub, github),
        Context.add(GlassHome, { directory: home }),
      )
    }),
  ).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
