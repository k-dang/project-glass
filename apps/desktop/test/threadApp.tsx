import { type AgentHarness, AgentModels, GitHubConnection, threadChanges } from "@glass/contracts"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Effect, Stream } from "effect"
import { afterEach } from "vite-plus/test"
import { App } from "../src/renderer/App"
import { backendLayerAtom } from "../src/renderer/backend"
import { thread } from "./thread"
import { testLayer } from "./testBackend"
import { RegistryProvider } from "./registry"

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

export const listModels = ({ harness }: { harness: AgentHarness }) =>
  Effect.succeed(harness === "pi" ? piModels : claudeModels)

export const mount = (
  handlers: Parameters<typeof testLayer>[0],
  path = `/threads/${thread.id}`,
) => {
  const backend = testLayer({
    GetConnection: () =>
      Effect.succeed(new GitHubConnection({ login: "kevin", tokenSource: "gh" })),
    WatchThreads: () => threadChanges(Stream.make([thread])),
    ListAgentModels: listModels,
    ...handlers,
  })

  window.history.replaceState(null, "", `#${path}`)

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <App />
    </RegistryProvider>,
  )

  return userEvent.setup()
}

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
