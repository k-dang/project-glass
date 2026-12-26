import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { GlassRpcs, localPlace, TOKEN_PARAM } from "@glass/contracts"
import { Cause, Effect, Predicate, Schema } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { connectRpcClient } from "../src/rpcSocket"
import { writeAgentCommands } from "./agentCommands"
import { followLauncher, markDemoFailed, markDemoSeeded } from "./demoHome"
import { startDemoServices } from "./demoServices"
import { demoCheckout, demoRepository, startDemoProviders } from "./demoThread"
import { FAKE_PI_MODEL } from "./fakeModelProvider"
import { needsYouWhen, requestsOf } from "./needsYouWhen"

const launcher = followLauncher()

const home = process.argv[2]!

const data = join(home, ".project-glass")

const endpoint = Schema.decodeUnknownSync(
  Schema.Struct({ url: Schema.String, token: Schema.String }),
)

const requestPermission = Effect.fnUntraced(function* (checkout: string, address: string) {
  const client = yield* connectRpcClient(GlassRpcs, address)
  yield* client.LinkLocalCheckout({ path: checkout })

  const thread = yield* client.CreateThread({
    checkout: { repository: demoRepository, baseBranch: "main" },
    place: localPlace,
    harness: "claude-code",
    model: null,
    effort: null,
    permissionMode: "default",
    message: "Please run `touch notes.txt`",
    images: [],
    localSkills: false,
  })

  yield* needsYouWhen(client, (items) =>
    requestsOf(items, thread.id).some(Predicate.isTagged("PermissionRequest")),
  )
})

const permission = Effect.gen(function* () {
  const checkout = demoCheckout(join(data, "demo", "repositories"))
  const message = yield* Effect.promise(() => launcher.incoming)
  const { url, token } = endpoint(message)

  const started = performance.now()

  yield* requestPermission(checkout, `${url}?${TOKEN_PARAM}=${token}`).pipe(
    Effect.timeout("60 seconds"),
  )

  return `Permission request ready in ${Math.round(performance.now() - started)} ms from backend connection`
}).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor), Effect.scoped)

const start = Effect.gen(function* () {
  const started = performance.now()
  const { environment, showcase, waitForReplies } = yield* startDemoServices(home)
  const providers = yield* startDemoProviders(join(data, "demo"), showcase, waitForReplies)
  const servicesMs = Math.round(performance.now() - started)

  mkdirSync(data, { recursive: true })
  writeFileSync(
    join(data, "settings.json"),
    JSON.stringify({ agentReviewEngine: { harness: "pi", model: FAKE_PI_MODEL, effort: null } }),
    { flag: "wx" },
  )
  writeAgentCommands(data, providers.commands)
  launcher.announce(
    { ...environment, ...providers.environment },
    { summary: `services ${servicesMs} ms`, prepared: Math.round(performance.now()) },
  )

  if (process.argv[3] === "permission") {
    yield* permission.pipe(
      Effect.map((report) => markDemoSeeded(data, report)),
      Effect.catchCause((cause) =>
        Effect.sync(() =>
          markDemoFailed(
            data,
            `Claude Code did not reach a waiting Permission request.\n${Cause.pretty(cause)}`,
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
