import { NodeFileSystem } from "@effect/platform-node"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, Schema, Stream } from "effect"
import { join } from "node:path"
import { callTool } from "../../test/subscriptionStore"
import { testConfig } from "../../test/testConfig"
import { ServerConfig } from "../ServerConfig"
import { FeedbackToolHandlers, FeedbackTools } from "./feedbackTools"
import { McpCaller, OutsideAgentCaller, ThreadCaller } from "./McpCredentials"

const services = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "glass-feedback-" })

    return FeedbackToolHandlers.pipe(
      Layer.provideMerge(testConfig({ GLASS_TOKEN: "unused", GLASS_HOME: home })),
    )
  }),
).pipe(Layer.provideMerge(NodeFileSystem.layer))

const feedback = {
  summary: "subscribe hides that it refuses drafts",
  details: "I expected its description to say so.",
}

const kept = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const directory = join((yield* ServerConfig).dataDirectory, "feedback")

  return (yield* fs.exists(directory))
    ? (yield* fs.readDirectory(directory)).map((name) => join(directory, name))
    : []
})

it.effect("keeps an agent's feedback with the Turn it came from", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const caller = { threadId: "thread", turnId: "turn" }
    yield* callTool(FeedbackTools, caller, "give_feedback", feedback)

    const [file, ...others] = yield* kept
    assert.deepStrictEqual(others, [])
    assert.match(file!, /-subscribe-hides-that-it-refuses-drafts-[0-9a-f]{8}\.md$/)

    const [note, facts] = (yield* fs.readFileString(file!)).split("\n\n```json\n")
    assert.equal(note, `${feedback.summary}\n\n${feedback.details}`)
    assert.deepStrictEqual(JSON.parse(facts!.replace("\n```\n", "")), {
      recordedAt: "1970-01-01T00:00:00.000Z",
      from: Schema.encodeSync(ThreadCaller)(ThreadCaller.make(caller)),
    })
  }).pipe(Effect.provide(services)),
)

it.effect("keeps feedback two Threads give in the same second under the same summary", () =>
  Effect.gen(function* () {
    for (const threadId of ["one", "two"])
      yield* callTool(FeedbackTools, { threadId, turnId: null }, "give_feedback", feedback)

    assert.lengthOf(yield* kept, 2)
  }).pipe(Effect.provide(services)),
)

it.effect("refuses feedback from an Outside agent", () =>
  Effect.gen(function* () {
    const tools = yield* FeedbackTools

    const refusal = yield* tools
      .handle("give_feedback", feedback)
      .pipe(
        Effect.flatMap(Stream.runCollect),
        Effect.provideService(
          McpCaller,
          new OutsideAgentCaller({ agentId: "agent", name: "Agent", session: "session" }),
        ),
        Effect.flip,
      )

    assert.include(refusal.message, "only from its own Threads")
    assert.deepStrictEqual(yield* kept, [])
  }).pipe(Effect.provide(services)),
)
