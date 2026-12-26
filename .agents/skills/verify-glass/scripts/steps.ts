import { Predicate } from "effect"

const STEP_COMMANDS = [
  "click",
  "hover",
  "js-click",
  "type",
  "press",
  "scroll",
  "paste-image",
  "wait",
  "text",
  "snapshot",
  "screenshot",
  "seeded",
  "choose-folder",
  "fake-github",
  "fake-model",
]

const QUOTED = /"([^"]*)"|'([^']*)'/g

const stepArgs = (step: string) => {
  if (/["']/.test(step.replace(QUOTED, ""))) throw new Error(`unclosed quote in: ${step}`)

  return Array.from(step.matchAll(/(?:[^\s"']|"[^"]*"|'[^']*')+/g), ([word]) =>
    word.replace(QUOTED, (_, double?: string, single?: string) => double ?? single ?? ""),
  )
}

export const runSteps = async (
  source: string,
  runStep: (args: Array<string>) => Promise<void>,
  captureFailure: () => Promise<ReadonlyArray<string>>,
) => {
  const steps = source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => ({ line, args: stepArgs(line) }))

  if (steps.length === 0) throw new Error("run needs at least one step")
  const unknown = steps.find(({ args }) => !STEP_COMMANDS.includes(args[0] ?? ""))

  if (unknown)
    throw new Error(`run can't take "${unknown.line}"; it takes ${STEP_COMMANDS.join(", ")}`)

  for (const [index, { line, args }] of steps.entries()) {
    console.log(`> ${line}`)

    try {
      await runStep(args)
    } catch (error) {
      const reason = Predicate.isError(error) ? error.message : String(error)
      throw new Error(
        [
          `step ${index + 1} of ${steps.length} failed, so the rest did not run: ${reason}`,
          ...(await captureFailure()),
        ].join("\n  "),
        { cause: error },
      )
    }
  }

  console.log(`All ${steps.length} steps passed`)
}
