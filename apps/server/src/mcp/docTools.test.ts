import { assert, it } from "@effect/vitest"
import { SandboxPlace } from "@glass/contracts"
import { Effect, Layer, Schema } from "effect"
import { callTool } from "../../test/subscriptionStore"
import { GlassDocs } from "../GlassDocs"
import { Threads } from "../Threads"
import { DocToolHandlers, DocTools } from "./docTools"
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

it.live("a Doc from a Sandbox Thread reaches another Lead once its own is removed", () =>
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
  }),
)

it.effect("refuses to list Docs for a Thread without a Lead", () =>
  Effect.gen(function* () {
    const caller = { threadId: "ordinary", turnId: null }
    const refusal = yield* Effect.flip(callTool(DocTools, caller, "list_glass_docs", {}))
    assert.include(refusal.message, "Only a Lead and the Threads it started")
  }).pipe(
    Effect.provide(DocToolHandlers),
    Effect.provide(Layer.mock(Threads)({ leadOf: () => Effect.succeedNone })),
    Effect.provide(Layer.mock(GlassDocs)({ list: Effect.succeed([]) })),
  ),
)
