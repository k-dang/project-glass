import { Effect, Layer, Predicate, Schema, Stream } from "effect"
import { withUnit } from "./wideEvents"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { LinkedCompletion, ToDos } from "./ToDos"
import { warn } from "./diagnosticLog"

const sameMerged = Schema.toEquivalence(Schema.Array(LinkedCompletion))

export const CompleteToDosOnMerge = Layer.effectDiscard(
  Effect.gen(function* () {
    const pullRequests = yield* ThreadPullRequests
    const toDos = yield* ToDos

    yield* pullRequests.watch().pipe(
      Stream.map((listed) =>
        listed.flatMap(({ threadId, state }) =>
          Predicate.isTagged(state, "Merged") ? [{ threadId, completedAt: state.mergedAt }] : [],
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
