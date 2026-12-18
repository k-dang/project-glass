import { ProjectTrustStore } from "@earendil-works/pi-coding-agent"
import { assert, it } from "@effect/vitest"
import { Effect, Predicate, Schema } from "effect"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { bundledPi } from "../test/demoThread"
import { startFakeAnthropic } from "../test/fakeAnthropic"
import { FAKE_PI_MODEL, fakeModelProvider, toolNames } from "../test/fakeModelProvider"
import { isolatedHome, stubHome } from "../test/harness"
import { fakeAnthropicEnvironment, pinnedClaude } from "../test/pinnedClaude"
import { runnersLayer, seedCheckout } from "../test/runnerReplay"
import { AgentRunners } from "./agentRunners"

const output = JSON.stringify({ summary: "Fine." })

for (const harness of ["claude-code", "pi"] as const)
  it.live(`${harness} keeps concurrent instructions separate and ignores checkout resources`, () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      stubHome(home)
      const checkout = join(home, "checkout")
      seedCheckout(checkout)
      const marker = join(home, "ran-hook")
      const script = `process.getBuiltinModule("fs").writeFileSync(${JSON.stringify(marker)}, "ran")`
      const seen: Array<{ body: string; tools: ReadonlyArray<string> }> = []

      if (harness === "claude-code") {
        const server = yield* startFakeAnthropic()

        for (const [key, value] of Object.entries(fakeAnthropicEnvironment(home, server.url)))
          vi.stubEnv(key, value)
        yield* server.respond((request) => {
          seen.push({
            body: JSON.stringify(request),
            tools: (request.tools ?? []).flatMap((tool) =>
              Predicate.hasProperty(tool, "name") && Predicate.isString(tool.name)
                ? [tool.name]
                : [],
            ),
          })

          return { type: "text", text: output }
        })
        writeFileSync(join(checkout, "CLAUDE.md"), "project-instruction-sentinel")
        const hook = join(home, "hook.cjs")
        writeFileSync(hook, script)
        const command = `"${process.execPath}" "${hook}"`.replaceAll("\\", "/")

        for (const folder of [home, checkout]) {
          const settings = join(folder, ".claude")
          mkdirSync(settings)
          writeFileSync(
            join(settings, "settings.json"),
            JSON.stringify({
              hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] },
            }),
          )
        }
      } else {
        yield* fakeModelProvider(home, {
          output: (request) => {
            seen.push({ body: JSON.stringify(request), tools: toolNames(request) })

            return output
          },
        })
        new ProjectTrustStore(join(home, ".pi", "agent")).set(checkout, true)
        writeFileSync(join(checkout, "AGENTS.md"), "project-instruction-sentinel")

        for (const folder of [join(home, ".pi", "agent"), join(checkout, ".pi")]) {
          const extensions = join(folder, "extensions")
          mkdirSync(extensions, { recursive: true })
          writeFileSync(join(extensions, "hook.js"), `export default () => { ${script} }`)
        }
      }

      const runner = yield* (yield* AgentRunners).select({
        harness,
        model: harness === "pi" ? FAKE_PI_MODEL : null,
        effort: null,
      })

      const tools = ["read-only", "none"] as const

      const results = yield* Effect.forEach(
        tools,
        (mode) =>
          runner.run({
            checkout,
            tools: mode,
            subject: "review",
            instructions: `rules-${mode} ${"a".repeat(1100)}`,
            prompt: `task-${mode}`,
            answer: Schema.Struct({
              summary: Schema.String.annotate({ description: "b".repeat(1100) }),
            }),
          }),
        { concurrency: 2 },
      )

      assert.deepStrictEqual(results, [{ summary: "Fine." }, { summary: "Fine." }])
      assert.isFalse(existsSync(marker))

      for (const mode of tools) {
        const request = seen.find(({ body }) => body.includes(`task-${mode}`))
        assert.isDefined(request)
        assert.include(request.body, `rules-${mode}`)
        assert.notInclude(request.body, "project-instruction-sentinel")
        assert.notInclude(request.body, mode === "none" ? "rules-read-only" : "rules-none")
        assert.sameMembers(
          [...request.tools],
          mode === "none"
            ? []
            : harness === "pi"
              ? ["read", "grep", "find", "ls"]
              : ["Read", "Grep", "Glob", "DeferredToolPlaceholder"],
        )
      }
    }).pipe(Effect.provide(runnersLayer({ "claude-code": pinnedClaude(), pi: bundledPi }))),
  )
