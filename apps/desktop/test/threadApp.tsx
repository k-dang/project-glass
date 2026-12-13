import { AgentHarness, AgentModels, harnessStatuses, HarnessUsable } from "@glass/contracts"
import { cleanup, screen, within } from "@testing-library/react"
import { Stream } from "effect"
import { afterEach } from "vite-plus/test"
import { thread } from "./thread"
import { combined, seedThreads, type TestBackend } from "./testBackend"
import { mountApp } from "./app"

const piModels = new AgentModels({
  defaultModel: { id: "glass-test/gpt-test", name: "gpt-test", efforts: [] },
  models: [
    { id: "glass-test/gpt-test", name: "gpt-test", efforts: [] },
    { id: "glass-test/thinker", name: "Thinker", efforts: ["off", "low", "high"] },
  ],
})

const claudeModels = new AgentModels({
  defaultModel: { id: "default", name: "Opus 5.5", efforts: ["low", "medium", "high"] },
  models: [{ id: "sonnet", name: "Sonnet 5.5", efforts: ["low", "high"] }],
})

export const modelOf = (harness: AgentHarness) =>
  ({ "claude-code": claudeModels, pi: piModels })[harness]

export const usableHarnesses = (
  models: (harness: AgentHarness) => AgentModels = modelOf,
  harnesses: ReadonlyArray<AgentHarness> = AgentHarness.literals,
) =>
  Stream.make(
    harnessStatuses(harnesses, (harness) => HarnessUsable.make({ models: models(harness) })),
  ).pipe(Stream.concat(Stream.never))

export const mount = (backend: TestBackend = {}, path = `/threads/${thread.id}`) =>
  mountApp(
    combined(
      { seed: seedThreads([thread]), handlers: { WatchHarnesses: () => usableHarnesses() } },
      backend,
    ),
    path,
  )

afterEach(() => {
  cleanup()
  localStorage.clear()
  window.history.replaceState(null, "", "#/")
})

export const choice = (picker: HTMLElement, group: string, item: string) =>
  within(within(picker).getByRole("group", { name: group })).getByRole("button", { name: item })

export const modelOption = async (name: string | RegExp) =>
  within(await screen.findByRole("dialog")).findByRole("option", { name })

export const pixel = {
  mediaType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
} as const
