import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { bundledPi } from "../../test/demoThread"
import { isolatedHome, stubHome } from "../../test/harness"
import { startPiRpc } from "./piRpc"
import { piSubagentStatusExtension, piSubagentStatusKey } from "./piSubagentStatus"

it.live("projects only running subagents into pi's RPC status", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    stubHome(home)
    vi.stubEnv("PI_OFFLINE", "1")
    const status = join(home, "status.js")
    const events = join(home, "events.js")
    writeFileSync(status, piSubagentStatusExtension)
    writeFileSync(
      events,
      `export default (pi) => {
  pi.on("session_start", () => {
    pi.events.emit("subagents:started", { id: "incomplete" })
    pi.events.emit("subagents:started", { id: "a", type: "Explore", description: "Read files" })
    pi.events.emit("subagents:started", { id: "b", type: "Plan", description: "Check scope" })
    pi.events.emit("subagents:completed", { id: "a" })
    pi.events.emit("subagents:failed", { id: "b", status: "stopped" })
  })
}`,
    )
    const seen: Array<string | undefined> = []

    const rpc = yield* startPiRpc(
      bundledPi,
      home,
      undefined,
      ["--no-session", "--extension", status, "--extension", events],
      {},
      (event) =>
        Effect.sync(() => {
          if (event.type === "extension_ui_request" && event.statusKey === piSubagentStatusKey)
            seen.push(event.statusText)
        }),
    )

    yield* rpc.request({ type: "get_state" }, Schema.Unknown)
    assert.deepStrictEqual(seen, [
      "Running a subagent: Explore: Read files",
      "Running 2 subagents: Explore: Read files, Plan: Check scope",
      "Running a subagent: Plan: Check scope",
      undefined,
    ])
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)
