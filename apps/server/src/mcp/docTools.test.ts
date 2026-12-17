import { assert, it } from "@effect/vitest"
import { SandboxPlace } from "@glass/contracts"
import { Effect, Schema } from "effect"
import {
  calledBy,
  callsFrom,
  createdBy,
  decodeCall,
  filing,
  forIssue,
  glassCall,
  settled,
  threadsFixture,
} from "../../test/threadsFixture"

const decodeDoc = decodeCall(Schema.Struct({ path: Schema.String, text: Schema.String }))

it.live("a Doc from a Sandbox Thread reaches another Lead once its own retires", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const lead = yield* f.startLead()
    const fromLead = callsFrom(f, lead.id)
    yield* fromLead(filing("Find out why it is slow"))

    const saving = glassCall("save_glass_doc", { name: "slow-start", text: "The cache." })

    const thread = createdBy(
      yield* fromLead(
        glassCall("create_thread", {
          ...forIssue(saving, 1),
          place: SandboxPlace.make({ providerId: "fake" }),
        }),
      ),
    )

    const [saved] = yield* f.transcript(thread.id, settled(1))
    assert.equal(calledBy(saved).status, "done")
    yield* f.client.RemoveThread({ threadId: lead.id })

    const next = yield* f.startLead()

    const read = decodeDoc(
      yield* callsFrom(f, next.id)(glassCall("read_glass_doc", { name: "slow-start" })),
    )

    assert.equal(read.text, "The cache.")
    assert.match(read.path, /docs[\\/]slow-start\.md$/)

    const ordinary = yield* f.start(glassCall("list_glass_docs", {}))
    const [refused] = yield* f.transcript(ordinary.id, settled(1))
    assert.include(calledBy(refused).text, "Only a Lead and the Threads it started")
  }),
)
