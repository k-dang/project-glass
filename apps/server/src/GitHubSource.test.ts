import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { MergeConflictEvent, PullRequestRef, referenceKey } from "@glass/contracts"
import { Effect, Layer, Stream } from "effect"
import { EventLog } from "./EventLog"
import { GitHubClient } from "./github/GitHubClient"
import { GitHubSource } from "./GitHubSource"
import { migrationLoader } from "./Migrations"
import { PullRequestMirror } from "./PullRequestMirror"
import { Subscriptions } from "./Subscriptions"
import { TrackedRepositories } from "./TrackedRepositories"

const pullRequest = new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 })

const subject = referenceKey(pullRequest)

const conflict = { subject, event: MergeConflictEvent.make({ pullRequest, base: "main" }) }

const mirror = Layer.unwrap(
  Effect.map(EventLog, (log) =>
    Layer.mock(PullRequestMirror)({
      afterSync: log.record("github", [conflict]).pipe(Effect.as(undefined)),
      changes: Stream.empty,
      readInDetail: () => Effect.void,
    }),
  ),
)

const database = SqliteMigrator.layer({ loader: migrationLoader }).pipe(
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
)

it.effect("tells an Event logged while Glass finds what stands", () =>
  Effect.gen(function* () {
    const source = yield* GitHubSource
    const log = yield* EventLog
    const after = yield* source.cursorBeforeStanding(pullRequest)
    const told = yield* log.after([{ source: "github", subject, after }])

    assert.deepStrictEqual(
      told.map(({ logged }) => logged.event),
      [conflict.event],
    )
  }).pipe(
    Effect.provide(
      GitHubSource.layer.pipe(
        Layer.provide(mirror),
        Layer.provide([
          Layer.mock(GitHubClient)({}),
          Layer.mock(TrackedRepositories)({}),
          Layer.mock(Subscriptions)({ changes: Stream.empty, about: () => Effect.succeed([]) }),
        ]),
        Layer.provideMerge(EventLog.layer),
        Layer.provide(database),
      ),
    ),
  ),
)
