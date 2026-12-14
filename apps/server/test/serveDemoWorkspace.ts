import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { GlassRpcs, localPlace, TOKEN_PARAM } from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { connectRpcClient } from "../src/rpcSocket"
import { writeAgentCommands } from "./agentCommands"
import { followLauncher, DEMO_FAILED, DEMO_READY } from "./demoHome"
import { startDemoServices } from "./demoServices"
import { demoCheckout, startDemoProviders } from "./demoThread"
import { FAKE_PI_MODEL } from "./fakeModelProvider"
import { inboxWhen, requestsOf } from "./inboxWhen"

const launcher = followLauncher()

const home = process.argv[2]!

const data = join(home, ".project-glass")

const endpoint = Schema.decodeUnknownSync(
  Schema.Struct({ url: Schema.String, token: Schema.String }),
)

const requestPermission = Effect.fnUntraced(function* (checkout: string, address: string) {
  const client = yield* connectRpcClient(GlassRpcs, address)
  const { repository } = yield* client.LinkLocalCheckout({ path: checkout })

  const thread = yield* client.CreateThread({
    repository,
    baseBranch: "main",
    place: localPlace,
    harness: "claude-code",
    model: null,
    effort: null,
    permissionMode: "default",
    message: "Please run `touch notes.txt`",
    images: [],
    skillPacks: [],
    localSkills: false,
  })

  yield* inboxWhen(client, (items) =>
    requestsOf(items, thread.id).some(Predicate.isTagged("PermissionRequest")),
  )
  writeFileSync(join(data, DEMO_READY), "")
})

const permission = Effect.gen(function* () {
  const checkout = demoCheckout(join(data, "demo", "repositories"))
  const message = yield* Effect.promise(() => launcher.incoming)
  const { url, token } = endpoint(message)

  yield* requestPermission(checkout, `${url}?${TOKEN_PARAM}=${token}`).pipe(
    Effect.timeout("60 seconds"),
  )
}).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor), Effect.scoped)

const start = Effect.gen(function* () {
  const { environment, showcase, waitForReplies } = yield* startDemoServices(home)
  const providers = yield* startDemoProviders(join(data, "demo"), showcase, waitForReplies)
  mkdirSync(data, { recursive: true })
  writeFileSync(
    join(data, "settings.json"),
    JSON.stringify({ agentReviewEngine: { harness: "pi", model: FAKE_PI_MODEL, effort: null } }),
    { flag: "wx" },
  )
  writeAgentCommands(data, providers.commands)
  launcher.announce({ ...environment, ...providers.environment })

  if (process.argv[3] === "permission") {
    yield* permission.pipe(
      Effect.catchCause(() =>
        Effect.sync(() =>
          writeFileSync(
            join(data, DEMO_FAILED),
            "Claude Code did not reach a waiting Permission request.",
          ),
        ),
      ),
    )
  }

  return yield* Effect.never
}).pipe(Effect.scoped)

if (process.argv[3] === "everyday") {
  const { runEveryday } = await import("./everydayDemo")
  runEveryday(launcher)
} else {
  await Effect.runPromise(start)
}
