import { Schema } from "effect"
import { basename } from "node:path"
import type { TourAnswer } from "../src/tourPrompt"
import { RATE_LIMIT_TITLE } from "./demoPullRequests"
import { demoTour } from "./demoTour"
import { tourOverviewExamples } from "./demoTourOverviews"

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
