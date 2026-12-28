import { AgentHarness, AgentModels, harnessStatuses, HarnessUsable } from "@glass/contracts"
import { cleanup, screen, within } from "@testing-library/react"
import type { UserEvent } from "@testing-library/user-event"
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

const codexModels = new AgentModels({
  defaultModel: { id: "gpt-codex", name: "GPT Codex", efforts: ["low", "high"] },
  models: [{ id: "gpt-codex", name: "GPT Codex", efforts: ["low", "high"] }],
})

const offered: Record<AgentHarness, AgentModels> = {
  "claude-code": claudeModels,
  pi: piModels,
  codex: codexModels,
}

export const modelOf = (harness: AgentHarness) => offered[harness]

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

export const pastePixel = (user: UserEvent) => {
  const bytes = Uint8Array.from(atob(pixel.data), (char) => char.charCodeAt(0))
  const clipboard = new DataTransfer()
  clipboard.items.add(new File([bytes], "pixel.png", { type: pixel.mediaType }))

  return user.paste(clipboard)
}
