import { Array as Arr, Effect, Layer, Schema, Stream } from "effect"
import { withUnit } from "./wideEvents"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { pullRequestsFinishedAt } from "./threadStanding"
import { LinkedCompletion, ToDos } from "./ToDos"
import { warn } from "./diagnosticLog"

const sameMerged = Schema.toEquivalence(Schema.Array(LinkedCompletion))

export const CompleteToDosOnMerge = Layer.effectDiscard(
  Effect.gen(function* () {
    const threadPullRequests = yield* ThreadPullRequests
    const toDos = yield* ToDos

    yield* threadPullRequests.watch().pipe(
      Stream.map((listed) =>
        Object.entries(Arr.groupBy(listed, ({ threadId }) => threadId)).flatMap(
          ([threadId, pullRequests]) => {
            const completedAt = pullRequestsFinishedAt(pullRequests.map(({ state }) => state))

            return completedAt === undefined ? [] : [{ threadId, completedAt }]
          },
        ),
      ),
      Stream.filter((merged) => merged.length > 0),
      Stream.changesWith(sameMerged),
      Stream.runForEach((merged) =>
        toDos.completeLinked(merged).pipe(
          Effect.catch((error) => warn("Couldn't mark a merged Thread's To-dos done", error)),
          withUnit("CompleteToDosOnMerge"),
        ),
      ),
      Effect.forkScoped,
    )
  }),
)
