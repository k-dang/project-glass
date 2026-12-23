import type { Chapter, Tour, TourBeforeAfter } from "@glass/contracts"

export type WrittenTour = Pick<Tour, "intent" | "diagram" | "beforeAfter" | "chapters">

const count = (text: string) =>
  text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length

const outline = ({ title, lines }: TourBeforeAfter) =>
  [
    title,
    ...lines.map(
      ({ depth, text, change }) =>
        `${{ unchanged: " ", added: "+", removed: "-" }[change]} ${"  ".repeat(depth)}${text}`,
    ),
  ].join("\n")

const visuals = ({ diagram, beforeAfter }: Pick<Chapter, "diagram" | "beforeAfter">) => [
  ...(diagram == null ? [] : [`Diagram:\n${diagram}`]),
  ...(beforeAfter == null ? [] : [`Before / after: ${outline(beforeAfter)}`]),
]

export const tourText = (tour: WrittenTour) =>
  [
    "# Tour overview",
    tour.intent,
    ...visuals(tour),
    ...tour.chapters.flatMap((chapter, index) => [
      `# Chapter ${index + 1}: ${chapter.title}`,
      chapter.explanation,
      ...visuals(chapter),
      ...(chapter.callouts ?? []).map(({ label }) => `Callout: ${label}`),
      ...chapter.files.map(({ path, summary }) => `File ${path}: ${summary}`),
    ]),
  ].join("\n\n")

export const wordsOf = (tour: WrittenTour) => {
  const intent = count(tour.intent)
  const perChapter = tour.chapters.map(({ explanation }) => count(explanation))
  const chapters = perChapter.reduce((sum, words) => sum + words, 0)

  const elsewhere = count(
    [tour, ...tour.chapters]
      .flatMap(({ diagram, beforeAfter }) => [
        ...Array.from(
          (diagram ?? "").matchAll(/[[({|]+"?([^\][(){}|"]+)"?[\])}|]+/g),
          ([, label]) => label,
        ),
        ...(beforeAfter == null
          ? []
          : [beforeAfter.title, ...beforeAfter.lines.map(({ text }) => text)]),
      ])
      .concat(
        tour.chapters.flatMap(({ title, files, callouts }) => [
          title,
          ...files.map(({ summary }) => summary),
          ...(callouts ?? []).map(({ label }) => label),
        ]),
      )
      .join(" "),
  )

  return { prose: intent + chapters, intent, perChapter, elsewhere }
}
