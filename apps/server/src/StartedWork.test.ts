import { assert, it } from "@effect/vitest"
import { localPlace } from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import {
  threadsFixture,
  calledBy,
  decodeCall,
  globalTurns,
  lastSettled,
  threadEventsTold,
  repository,
  sendGlobal,
  settled,
} from "../test/threadsFixture"
import { StartedItem } from "./StartedWork"

const decodeListed = decodeCall(Schema.Struct({ items: Schema.Array(StartedItem) }))

// Flaky: Expected string decoding listed work after restart, then passed alone on the same seed.
it.live.skip(
  "lists the Threads the Global chat created or messaged, with the message that asked, after a restart",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const fromUi = yield* f.start("Say hello")
      const messaged = yield* f.start("Say hi")
      yield* f.transcript(fromUi.id, settled(1))
      yield* f.transcript(messaged.id, settled(1))

      const create = `call:create_thread ${JSON.stringify({
        repository: { owner: repository.owner, repo: repository.repo },
        baseBranch: "main",
        place: localPlace,
        harness: "pi",
        model: null,
        effort: null,
        message: "Investigate",
      })}`

      const message = `call:send_thread_message ${JSON.stringify({ threadId: messaged.id, message: "Again" })}`

      yield* sendGlobal(f.client, create)
      yield* sendGlobal(f.client, message)
      yield* globalTurns(f.client, settled(2))

      const created = (yield* f.threads).find(({ id }) => id !== fromUi.id && id !== messaged.id)

      assert.isDefined(created)
      yield* f.transcript(created.id, settled(1))
      yield* f.transcript(messaged.id, settled(2))

      yield* globalTurns(
        f.client,
        (turns) =>
          turns.every(({ ended }) => ended !== null) &&
          [created.id, messaged.id].every((id) =>
            threadEventsTold(turns).some(([threadId]) => threadId === id),
          ),
      )

      const restarted = yield* f.restart
      yield* sendGlobal(restarted, "call:list_started_work")
      const turns = yield* globalTurns(restarted, lastSettled("call:list_started_work"))

      assert.deepStrictEqual(
        decodeListed(calledBy(turns.at(-1))).items.map((item) => [
          Predicate.isTagged(item, "Thread") && item.thread.id,
          item.state,
          item.askedWith,
        ]),
        [
          [created.id, "finished", create],
          [messaged.id, "finished", message],
        ],
      )
    }),
)
