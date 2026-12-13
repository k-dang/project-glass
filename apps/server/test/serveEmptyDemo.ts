import { Effect } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { writeAgentCommands } from "./agentCommands"
import { startDemoServices } from "./demoServices"
import { startDemoProviders } from "./demoThread"
import { FAKE_PI_MODEL } from "./fakeModelProvider"

const home = process.argv[2]!

const data = join(home, ".project-glass")

Effect.runPromise(
  Effect.gen(function* () {
    const { environment, showcase } = yield* startDemoServices
    const providers = yield* startDemoProviders(join(data, "demo"), showcase)
    mkdirSync(data, { recursive: true })
    writeFileSync(
      join(data, "settings.json"),
      JSON.stringify({ agentReviewEngine: { harness: "pi", model: FAKE_PI_MODEL, effort: null } }),
      { flag: "wx" },
    )
    writeAgentCommands(data, providers.commands)
    process.send!({ ...environment, ...providers.environment })

    return yield* Effect.never
  }).pipe(Effect.scoped),
).catch((error) => {
  console.error(error)
  process.exit(1)
})
