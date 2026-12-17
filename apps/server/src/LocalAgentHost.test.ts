import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { Socket } from "effect/socket"
import { assert, it } from "@effect/vitest"
import { type HarnessStatuses, localPlace } from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { pathToFileURL } from "node:url"
import { join } from "node:path"
import { hostExited, runningHost } from "../test/agentHostProcesses"
import { hostRecordPath, RecordedHost } from "./agentHost/hostAddress"
import { isolatedHome } from "../test/harness"
import { shown } from "../test/hostHarnesses"
import { scriptedHost, threadsFixture, threadsFixtureWith } from "../test/threadsFixture"
import { until } from "../test/until"

it.live("turns a harness off on the running agent host when Settings change", () =>
  Effect.gen(function* () {
    const { client } = yield* threadsFixture

    const statuses = (holds: (statuses: HarnessStatuses) => boolean) =>
      until(client.WatchHarnesses({ place: localPlace }), holds)

    yield* statuses((all) => Predicate.isTagged(all.pi, "Usable"))

    const saved = yield* client.GetHarnessSettings()

    yield* client.SetHarnessSettings({
      harnesses: { ...saved, pi: { ...saved.pi, enabled: false } },
    })

    const changed = yield* statuses((all) => Predicate.isTagged(all.pi, "Off"))

    assert.deepStrictEqual(shown(changed), ["claude-code: Usable", "pi: Off", "codex: Usable"])
  }).pipe(Effect.scoped),
)

it.live("says why no harness can run when the agent host can't start, except one turned off", () =>
  Effect.gen(function* () {
    const bundle = join(yield* isolatedHome, "agentHost.mjs")
    const { client } = yield* threadsFixtureWith({ agentHostBundle: bundle })
    const saved = yield* client.GetHarnessSettings()

    yield* client.SetHarnessSettings({
      harnesses: { ...saved, pi: { ...saved.pi, enabled: false } },
    })

    const hostless = yield* until(
      client.WatchHarnesses({ place: localPlace }),
      (all) =>
        Predicate.isTagged(all.pi, "Off") && Predicate.isTagged(all["claude-code"], "Unusable"),
    )

    assert.deepStrictEqual(shown(hostless), [
      "claude-code: Glass couldn't start the process that runs Threads. Try again; Glass's backend log has the details.",
      "pi: Off",
      "codex: Glass couldn't start the process that runs Threads. Try again; Glass's backend log has the details.",
    ])
  }).pipe(Effect.scoped),
)

it.live(
  "discards a launch whose tool offer fails and reads the rebuilt bundle on the next launch",
  () =>
    Effect.gen(function* () {
      const makeSocket = yield* Socket.WebSocketConstructor
      let refuse = true
      let refused = 0

      const constructor: Socket.WebSocketConstructor["Service"] = (url, options) => {
        const socket = makeSocket(url, options)
        const send = socket.send.bind(socket)
        socket.send = (data) => {
          if (refuse && Predicate.isString(data) && data.includes('"OfferGlassTools"')) {
            refused++

            return send(data.replace(/"host":"[^"]+"/u, '"host":"replaced"'))
          }

          send(data)
        }

        return socket
      }

      const bundle = join(yield* isolatedHome, "agentHost.mjs")
      writeFileSync(bundle, `import ${JSON.stringify(pathToFileURL(scriptedHost).href)}\n`)

      const { client, home } = yield* threadsFixtureWith({ agentHostBundle: bundle }).pipe(
        Effect.provideService(Socket.WebSocketConstructor, constructor),
      )

      const record = hostRecordPath(join(home, ".project-glass"))
      yield* client.RefreshHarness({ place: localPlace, harness: "pi" })
      assert.isAbove(refused, 0)
      assert.isFalse(existsSync(record))
      yield* hostExited(runningHost(home))

      refuse = false
      appendFileSync(bundle, "\n")
      yield* until(client.WatchHarnesses({ place: localPlace }), (all) =>
        Predicate.isTagged(all.pi, "Usable"),
      )
      const current = Schema.decodeUnknownSync(RecordedHost)(readFileSync(record, "utf8"))
      assert.equal(
        current.fingerprint,
        createHash("sha256").update(readFileSync(bundle)).digest("base64url"),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)
