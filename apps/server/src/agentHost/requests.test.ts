import { assert, it } from "@effect/vitest"
import { AllowRequest } from "@glass/contracts"
import { Effect, Queue } from "effect"
import type { Input } from "./piTurn"
import { waitingRequests } from "./requests"
import { permissionRequest } from "./toolCalls"

it.effect("withdraws all requests before a late answer can reach the next one", () =>
  Effect.gen(function* () {
    const requests = waitingRequests(yield* Queue.unbounded<Input>())
    const answer = requests.answerWhile(() => true)
    const first = permissionRequest("first", "write", { path: "one.txt" })
    const second = permissionRequest("second", "write", { path: "two.txt" })
    const replies: Array<string> = []

    yield* requests.ask(first, (reply) =>
      Effect.gen(function* () {
        assert.isNull(reply)
        replies.push(first.requestId)

        const late = yield* answer(second.requestId, AllowRequest.make({})).pipe(
          Effect.match({ onSuccess: () => "answered", onFailure: (error) => error._tag }),
        )

        assert.equal(late, "RequestNotWaiting")
      }),
    )
    yield* requests.ask(second, (reply) =>
      Effect.sync(() => {
        assert.isNull(reply)
        replies.push(second.requestId)
      }),
    )

    yield* requests.withdrawAll
    yield* requests.withdraw(second.requestId)
    assert.isFalse(yield* requests.expire(first))
    assert.deepStrictEqual(replies, ["first", "second"])
  }),
)
