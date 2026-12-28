import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Fiber, FileSystem, Layer, PlatformError } from "effect"
import { TestClock } from "effect/testing"
import { existsSync } from "node:fs"
import { mkdir, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { isolatedHome } from "../test/harness"
import { eventually } from "../test/eventually"
import { Plugins } from "./Plugins"
import { wideEvents } from "./wideEvents"

const providerPlugin = (id: string, harnesses: ReadonlyArray<string> = ["pi"]) => `
export default (glass) => {
  glass.registerSandboxProvider(${JSON.stringify(id)}, {
    harnesses: ${JSON.stringify(harnesses)},
    prepare: async () => ({ state: null, allocate: async () => async () => {} }),
    target: async () => ({ url: "http://sandbox", headers: {} }),
    remove: async () => {},
    models: async () => ({ defaultModel: null, models: [] }),
  })
}
`

const write = (path: string, contents: string) =>
  Effect.promise(async () => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, contents)
  })

const loadPlugins = (directory: string, services = NodeServices.layer) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(Plugins.layerFrom(directory).pipe(Layer.provide(services)))

    return [...Context.get(context, Plugins).sandboxProviders.keys()]
  })

describe("Plugins", () => {
  it.live("skips a Sandbox provider that doesn't list Agent harnesses Glass knows", () =>
    Effect.gen(function* () {
      const plugins = yield* isolatedHome
      yield* write(join(plugins, "empty.js"), providerPlugin("empty", []))
      yield* write(join(plugins, "unknown.js"), providerPlugin("unknown", ["pi", "gemini"]))
      yield* write(
        join(plugins, "null.js"),
        `export default (glass) => glass.registerSandboxProvider("null", null)`,
      )
      yield* write(join(plugins, "valid.js"), providerPlugin("valid"))

      assert.deepStrictEqual(yield* loadPlugins(plugins), ["valid"])
    }),
  )

  it.live("loads a TypeScript folder plugin that imports from its own node_modules", () =>
    Effect.gen(function* () {
      const plugins = yield* isolatedHome
      const folder = join(plugins, "typed")
      yield* write(
        join(folder, "node_modules", "provider-id", "package.json"),
        JSON.stringify({ name: "provider-id", main: "index.js" }),
      )
      yield* write(join(folder, "node_modules", "provider-id", "index.js"), `exports.id = "typed"`)
      yield* write(
        join(folder, "index.ts"),
        `import { id } from "provider-id"
type Glass = { registerSandboxProvider: (id: string, provider: unknown) => void }
export default (glass: Glass): void => {
  glass.registerSandboxProvider(id, { harnesses: ["pi"] } as unknown)
}
`,
      )

      assert.deepStrictEqual(yield* loadPlugins(plugins), ["typed"])
    }),
  )

  it.live("starts a folder plugin at the entry its package.json names under glass", () =>
    Effect.gen(function* () {
      const plugins = yield* isolatedHome
      const folder = join(plugins, "packaged")
      yield* write(join(folder, "package.json"), JSON.stringify({ glass: "src/plugin.js" }))
      yield* write(join(folder, "src", "plugin.js"), providerPlugin("packaged"))

      assert.deepStrictEqual(yield* loadPlugins(plugins), ["packaged"])
    }),
  )

  it.live("follows a symlink to a plugin folder kept elsewhere", () =>
    Effect.gen(function* () {
      const plugins = yield* isolatedHome
      const elsewhere = yield* isolatedHome
      yield* write(join(elsewhere, "index.js"), providerPlugin("linked"))
      yield* Effect.promise(() => symlink(elsewhere, join(plugins, "linked")))

      assert.deepStrictEqual(yield* loadPlugins(plugins), ["linked"])
    }),
  )

  it.effect("logs and skips plugins that fail, and still loads the rest", () =>
    Effect.gen(function* () {
      const plugins = yield* isolatedHome
      yield* write(join(plugins, "a-throws.js"), `export default () => { throw new Error("boom") }`)
      yield* write(join(plugins, "b-no-factory.js"), `export const value = 1`)
      yield* write(join(plugins, "c-fine.js"), providerPlugin("fine"))
      yield* write(join(plugins, "d-duplicate.js"), providerPlugin("fine"))
      yield* write(join(plugins, "e-bad-id.js"), providerPlugin("sandbox:Fine"))
      const factoryStarted = join(plugins, "factory-started")

      yield* write(
        join(plugins, "f-hangs.js"),
        `import { writeFileSync } from "node:fs"
export default () => {
  writeFileSync(${JSON.stringify(factoryStarted)}, "")
  return new Promise(() => {})
}`,
      )
      yield* write(join(plugins, "g-unreadable", "index.js"), providerPlugin("unreadable"))

      const services = Layer.effect(
        FileSystem.FileSystem,
        Effect.map(FileSystem.FileSystem, (fs) => ({
          ...fs,
          readDirectory: (path: string) =>
            path === join(plugins, "g-unreadable")
              ? Effect.fail(
                  PlatformError.systemError({
                    // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- systemError requires a reason tag option.
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "readDirectory",
                    pathOrDescriptor: path,
                  }),
                )
              : fs.readDirectory(path),
        })),
      ).pipe(Layer.provideMerge(NodeServices.layer))

      const logged: Array<string> = []

      const loading = yield* loadPlugins(plugins, services).pipe(
        Effect.provide(wideEvents("backend", (line) => logged.push(line))),
        Effect.forkChild({ startImmediately: true }),
      )

      yield* eventually(Effect.sync(() => assert.isTrue(existsSync(factoryStarted))))
      yield* TestClock.adjust("11 seconds")

      const providers = yield* Fiber.join(loading)

      assert.deepStrictEqual(providers, ["fine"])
      const lines = logged.map((line) => JSON.parse(line))
      assert.deepStrictEqual(
        lines.map((line) => line.message),
        [
          `Couldn't load the Plugin at ${join(plugins, "a-throws.js")}`,
          `Couldn't load the Plugin at ${join(plugins, "b-no-factory.js")}`,
          `Skipped Sandbox provider "fine" of ${join(plugins, "d-duplicate.js")}: it's already registered`,
          `Skipped Sandbox provider "sandbox:Fine" of ${join(plugins, "e-bad-id.js")}: its id isn't lowercase letters, digits, and dashes`,
          `Couldn't load the Plugin at ${join(plugins, "f-hangs.js")}`,
          `Couldn't load the Plugin at ${join(plugins, "g-unreadable")}`,
        ],
      )
      assert.include(lines[0].error.message, "boom")
      assert.strictEqual(lines.at(-1).error.tag, "PlatformError")
    }),
  )
})
