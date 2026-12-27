import { Effect, Layer, Schema } from "effect"
import { basename } from "node:path"
import { agentFailure } from "../src/agentFailure"
import { AgentRunners } from "../src/agentRunners"
import { AskAgentAnswer } from "../src/askPrompt"
import { parsePiModelId } from "../src/piModelId"
import { ThreadNameAnswer } from "../src/ThreadNames"
import { TourAnswer } from "../src/tourPrompt"
import { RATE_LIMIT_TITLE } from "./demoPullRequests"
import { demoTour } from "./demoTour"
import { tourOverviewExamples } from "./demoTourOverviews"
import { FAKE_PI_MODEL } from "./fakeModelProvider"

const chapterSize = 2

const material = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.String,
    line: Schema.optional(
      Schema.Struct({
        path: Schema.String,
        number: Schema.Int,
        side: Schema.Literals(["head", "base"]),
        text: Schema.String,
      }),
    ),
    files: Schema.optional(Schema.Array(Schema.Struct({ path: Schema.String }))),
  }),
)

export const decodeMaterial = (prompt: string) =>
  Schema.decodeUnknownSync(material)(prompt.slice(prompt.indexOf("{")).split("\n")[0])

export const requestToName = (prompt: string) =>
  /^<request>\n([\s\S]*)\n<\/request>/.exec(prompt)?.[1]

export const syntheticTour = (prompt: string): TourAnswer => {
  const { title, files = [] } = decodeMaterial(prompt)

  if (title === RATE_LIMIT_TITLE) return demoTour

  const example = tourOverviewExamples.find((entry) => entry.title === title)

  if (example !== undefined) return example.tour

  const paths = files.map((file) => file.path)
  const placed = paths.length > chapterSize ? paths.slice(0, -1) : paths

  const chapters = Array.from({ length: Math.ceil(placed.length / chapterSize) }, (_, index) => {
    const chapterPaths = placed.slice(index * chapterSize, (index + 1) * chapterSize)

    return {
      title: `Synthetic Chapter ${index + 1}`,
      explanation: `This scripted Chapter covers ${chapterPaths
        .map((path) => `\`${path}\``)
        .join(" and ")}, in the order the PR lists them.`,
      files: chapterPaths.map((path) => ({
        path,
        summary: `Synthetic summary of ${basename(path)}.`,
      })),
    }
  })

  return {
    intent: `Synthetic Tour of "${title}", written without a model.`,
    chapters,
    unplacedFiles: paths.slice(placed.length),
  }
}

type SyntheticAnswer = ThreadNameAnswer | AskAgentAnswer

export const fakeAgentRunners = (
  nameFor: (request: string) => ThreadNameAnswer | undefined,
  pace: Effect.Effect<void> = Effect.void,
) =>
  Layer.effect(
    AgentRunners,
    Effect.map(AgentRunners, (runners) =>
      AgentRunners.of({
        select: (engine) =>
          Effect.succeed({
            run: (task) => {
              const decode = (answer: SyntheticAnswer) =>
                Schema.decodeUnknownEffect(task.answer)(answer).pipe(Effect.orDie)

              if (Object.is(task.answer, ThreadNameAnswer)) {
                const request = requestToName(task.prompt)
                const named = request === undefined ? undefined : nameFor(request)

                if (named !== undefined) return decode(named)
              } else if (
                Object.is(task.answer, AskAgentAnswer) &&
                (engine.harness === "claude-code" ||
                  (engine.harness === "pi" && engine.model !== FAKE_PI_MODEL))
              ) {
                return pace.pipe(
                  Effect.andThen(
                    decode({ answer: "A synthetic answer: no agent read this code." }),
                  ),
                )
              }

              if (
                Object.is(task.answer, TourAnswer) &&
                engine.harness === "pi" &&
                engine.model !== null &&
                parsePiModelId(engine.model)?.provider !== "glass-test"
              )
                return Effect.fail(
                  agentFailure(
                    "not-ready",
                    "Choose a local glass-test model for demo pi Tours.",
                    engine,
                  ),
                )

              return runners.select(engine).pipe(
                Effect.flatMap((runner) => runner.run(task)),
                Effect.scoped,
              )
            },
          }),
      }),
    ),
  ).pipe(Layer.provide(AgentRunners.layer))
