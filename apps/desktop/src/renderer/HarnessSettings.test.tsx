// @vitest-environment happy-dom
import { HarnessUnusable, HarnessUsable } from "@glass/contracts"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Stream } from "effect"
import { afterEach, expect, it } from "vite-plus/test"
import { RegistryProvider } from "../../test/registry"
import { type HeldCall, hold, next, testLayer } from "../../test/testBackend"
import { modelOf } from "../../test/threadApp"
import { backendLayerAtom } from "./backend"
import { HarnessSettings } from "./HarnessSettings"

afterEach(cleanup)

it("shows each harness's status and saves a switch or a command as soon as it changes", async () => {
  const saves: Array<HeldCall<"SetHarnessSettings">> = []

  const backend = testLayer({
    handlers: {
      SetHarnessSettings: hold(saves),
      WatchHarnesses: () =>
        Stream.make({
          "claude-code": HarnessUnusable.make({ problem: "Claude Code isn't installed." }),
          pi: HarnessUsable.make({ models: modelOf("pi") }),
        }).pipe(Stream.concat(Stream.never)),
    },
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <HarnessSettings />
    </RegistryProvider>,
  )

  const user = userEvent.setup()

  expect(await screen.findByText("Claude Code isn't installed.")).toBeTruthy()
  expect(screen.getByText("Ready, with 2 models.")).toBeTruthy()

  await user.click(screen.getByRole("switch", { name: "pi" }))
  const off = await next(saves)
  expect(off.payload.harnesses.pi).toEqual({ enabled: false, command: "pi" })
  off.proceed()

  const [claudeCommand] = screen.getAllByRole("textbox", { name: "Command" })
  await user.clear(claudeCommand!)
  await user.type(claudeCommand!, " /opt/claude {Enter}")
  const moved = await next(saves)
  expect(moved.payload.harnesses).toEqual({
    "claude-code": { enabled: true, command: "/opt/claude" },
    pi: { enabled: false, command: "pi" },
    codex: { enabled: true, command: "codex" },
  })
})
