import * as NodeServices from "@effect/platform-node/NodeServices"
import { PullRequestRef, Revision } from "@glass/contracts"
import { ConfigProvider, Effect, Layer, Schema, Stream } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { CheckoutRuns } from "../../server/src/CheckoutRuns"
import { Checkouts } from "../../server/src/Checkouts"
import { DatabaseLive } from "../../server/src/Database"
import { ServerConfig } from "../../server/src/ServerConfig"
import { SettingsStore } from "../../server/src/SettingsStore"
import { Tours } from "../../server/src/Tours"
import { AgentRunners } from "../../server/src/agentRunners"
import { Git } from "../../server/src/git"
import { GitHubAuth } from "../../server/src/github/GitHubAuth"
import { GitHubClient } from "../../server/src/github/GitHubClient"
import { TourAnswer, tourInstructions, tourPrompt } from "../../server/src/tourPrompt"
import { pinnedClaude } from "../../server/test/pinnedClaude"
import { singleCommand, tappedSpawn } from "../../server/test/replay"
import { type Case, OWNER, REPO } from "./cases"
import type { WrittenTour } from "./tourText"

const MODEL = "claude-sonnet-5-6"

export const writerInput = [
  MODEL,
  tourInstructions,
  JSON.stringify(Schema.toJsonSchemaDocument(TourAnswer)),
].join("\n\n")

const Envelope = Schema.fromJsonString(
  Schema.Struct({
    total_cost_usd: Schema.Number,
    modelUsage: Schema.Record(Schema.String, Schema.Unknown),
  }),
)

const configAt = (home: string) =>
  ServerConfig.layer.pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({
          GLASS_PORT: "0",
          GLASS_TOKEN: "unused",
          GLASS_HOME: home,
        }),
      ),
    ),
  )

const refOf = ({ number }: Case) => new PullRequestRef({ owner: OWNER, repo: REPO, number })

const github = (home: string) =>
  GitHubClient.layer.pipe(
    Layer.provideMerge(GitHubAuth.layer),
    Layer.provide(configAt(home)),
    Layer.provideMerge(NodeServices.layer),
  )

export const readMaterial = (picked: Case, home: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return tourPrompt(yield* (yield* GitHubClient).tourInput(refOf(picked), new Revision(picked)))
    }).pipe(Effect.provide(github(home))),
  )

export const writeTour = async (picked: Case, home: string, attemptHome: string) => {
  const dataDirectory = join(attemptHome, ".project-glass")
  mkdirSync(dataDirectory, { recursive: true })
  writeFileSync(
    join(dataDirectory, "settings.json"),
    JSON.stringify({
      tourEngine: { harness: "claude-code", model: MODEL, effort: null },
      harnesses: { "claude-code": { enabled: true, command: pinnedClaude() } },
    }),
  )

  let output = ""

  const recorded = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner

      return ChildProcessSpawner.make((command) =>
        Effect.flatMap(singleCommand(command), (given) =>
          tappedSpawn(real, given, { stdout: (text) => (output += text), exit: () => {} }),
        ),
      )
    }),
  )

  const live = Tours.layer.pipe(
    Layer.provide(CheckoutRuns.layer),
    Layer.provide(AgentRunners.layer.pipe(Layer.provide(recorded))),
    Layer.provide(Checkouts.layer.pipe(Layer.provide(configAt(home)))),
    Layer.provide(Git.layer),
    Layer.provide(Layer.merge(SettingsStore.layer, DatabaseLive)),
    Layer.provide(configAt(attemptHome)),
    Layer.provide(github(home)),
  )

  const last = await Effect.runPromise(
    Effect.gen(function* () {
      const tours = yield* Tours
      const ref = refOf(picked)
      yield* tours.write(ref, new Revision(picked))

      return yield* tours.watch(ref).pipe(
        Stream.filter(({ job }) => job.status !== "writing"),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      )
    }).pipe(Effect.provide(live)),
  )

  if (last.job.status !== "finished" || last.tour === null)
    throw new Error(`No Tour: ${JSON.stringify(last.job)} ${output.slice(-1500)}`)

  const spent = Schema.decodeUnknownSync(Envelope)(output)

  if (!(MODEL in spent.modelUsage))
    throw new Error(`Written by ${Object.keys(spent.modelUsage).join(", ")}, not ${MODEL}`)

  const tour: WrittenTour = last.tour

  return { tour, cost: spent.total_cost_usd }
}
