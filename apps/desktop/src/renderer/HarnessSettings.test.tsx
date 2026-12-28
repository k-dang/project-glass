// @vitest-environment happy-dom
import {
  HarnessUnusable,
  HarnessUsable,
  type HarnessVersions,
  UpgradeFailed,
  UpgradeIdle,
  UpgradeRunning,
} from "@glass/contracts"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Stream, SubscriptionRef } from "effect"
import { afterEach, expect, it } from "vite-plus/test"
import { RegistryProvider } from "../../test/registry"
import { type HeldCall, hold, next, run, testLayer } from "../../test/testBackend"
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

it("offers an upgrade only for an outdated harness, and says why one failed", async () => {
  const pi = { installed: "1.11.0", latest: "1.12.0" }
  const upgrades: Array<HeldCall<"UpgradeHarness">> = []

  const versions = await run(
    SubscriptionRef.make<HarnessVersions>({
      "claude-code": { installed: "2.1.358", latest: "2.1.358", upgrade: UpgradeIdle.make({}) },
      pi: { ...pi, upgrade: UpgradeIdle.make({}) },
      codex: { installed: "0.180.0", latest: null, upgrade: UpgradeIdle.make({}) },
    }),
  )

  const backend = testLayer({
    handlers: {
      UpgradeHarness: hold(upgrades),
      WatchHarnessVersions: () => SubscriptionRef.changes(versions),
    },
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <HarnessSettings />
    </RegistryProvider>,
  )

  const upgrade = await screen.findByRole("button", { name: /^Upgrade / })
  expect(upgrade.textContent).toBe("Upgrade to 1.12.0")
  await userEvent.click(upgrade)
  expect((await next(upgrades)).payload).toEqual({ harness: "pi" })

  await run(SubscriptionRef.set(versions, { pi: { ...pi, upgrade: UpgradeRunning.make({}) } }))
  const upgrading = await screen.findByRole("button", { name: "Upgrading pi" })
  expect(upgrading.hasAttribute("disabled")).toBe(true)

  await run(
    SubscriptionRef.set(versions, {
      pi: { ...pi, upgrade: UpgradeFailed.make({ problem: "Disk is full" }) },
    }),
  )
  expect((await screen.findByRole("alert")).textContent).toBe("pi didn't upgrade: Disk is full")
  expect(screen.getByRole("button", { name: "Upgrade pi to 1.12.0" })).toBeTruthy()

  await run(
    SubscriptionRef.set(versions, {
      pi: { ...pi, installed: null, upgrade: UpgradeFailed.make({ problem: "It broke" }) },
    }),
  )
  expect(await screen.findByText("pi didn't upgrade: It broke")).toBeTruthy()
})
