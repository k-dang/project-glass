import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { Socket } from "effect/socket"
import { assert, it } from "@effect/vitest"
import {
  type HarnessStatuses,
  localPlace,
  TextPart,
  type Turn,
  TurnCutOff,
  TurnDone,
} from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { pathToFileURL } from "node:url"
import { join } from "node:path"
import { hostExited, killHost, runningHost } from "../test/agentHostProcesses"
import { hostJournalShows } from "../test/recordedHost"
import { HOST_TOKEN_HEADER, hostRecordPath, RecordedHost } from "./agentHost/hostAddress"
import type { HostEvent } from "./agentHost/protocol"
import { eventually } from "../test/eventually"
import { isolatedHome } from "../test/harness"
import { shown } from "../test/hostHarnesses"
import {
  globalTurns,
  holding,
  lastText,
  scriptedHost,
  sendGlobal,
  settled,
  threadsFixture,
  threadsFixtureWith,
} from "../test/threadsFixture"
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
      "claude-code: Glass couldn't start the process that runs Threads. Restart Glass and try again.",
      "pi: Off",
      "codex: Glass couldn't start the process that runs Threads. Restart Glass and try again.",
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

const newest = (frame: string, field: "sequence" | "through") =>
  Math.max(
    0,
    ...Array.from(frame.matchAll(new RegExp(`"${field}":(\\d+)`, "g")), ([, n]) => Number(n)),
  )

const hostLink = Effect.gen(function* () {
  const makeSocket = yield* Socket.WebSocketConstructor
  let current: Socket.WebSocketLike | null = null
  let dropsAcknowledgements = false
  let withholds = false
  let received = 0
  let acknowledged = 0

  const constructor: Socket.WebSocketConstructor["Service"] = (url, options) => {
    const socket = makeSocket(url, options)

    const toHost =
      Predicate.hasProperty(options, "headers") &&
      Predicate.hasProperty(options.headers, HOST_TOKEN_HEADER)

    if (!toHost) return socket

    current = socket
    const send = socket.send.bind(socket)
    const addEventListener = socket.addEventListener.bind(socket)

    socket.send = (data) => {
      const frame = String(data)

      if (frame.includes('"Acknowledge"')) {
        if (dropsAcknowledgements) return
        acknowledged = Math.max(acknowledged, newest(frame, "through"))
      }

      send(data)
    }

    socket.addEventListener = (type, listener, listening) =>
      addEventListener(
        type,
        type === "message"
          ? (event) => {
              if (withholds) return

              received = Math.max(received, newest(String(event.data), "sequence"))
              listener(event)
            }
          : listener,
        listening,
      )

    return socket
  }

  return {
    constructor,
    allAcknowledged: eventually(
      Effect.sync(() => {
        assert.isAbove(received, 0)
        assert.equal(acknowledged, received)
      }),
    ),
    dropAcknowledgements: Effect.sync(() => {
      dropsAcknowledgements = true
    }),
    drop: Effect.sync(() => {
      dropsAcknowledgements = false
      current?.close()
    }),
    withhold: Effect.sync(() => {
      withholds = true
    }),
    deliver: Effect.sync(() => {
      withholds = false
    }),
  }
})

const besideAThread = Effect.fnUntraced(function* (message: string, toThread = message) {
  const link = yield* hostLink

  const f = yield* threadsFixture.pipe(
    Effect.provideService(Socket.WebSocketConstructor, link.constructor),
  )

  const { id } = yield* f.start(toThread)
  yield* sendGlobal(f.client, message)

  return { ...f, link, id }
})

const writtenForBoth = (home: string, event: HostEvent["_tag"]) =>
  hostJournalShows(
    home,
    (entries) =>
      new Set(
        entries.flatMap((entry) =>
          Predicate.isTagged(entry.event, event) ? [entry.threadId] : [],
        ),
      ).size === 2,
    `${event} from the Thread and the Global chat`,
  )

const saying = (text: string) => (turns: ReadonlyArray<Turn>) =>
  lastText(turns.at(-1))?.text === text

const endings = (turns: ReadonlyArray<Turn>) => turns.map(({ ended }) => ended?.ending)

it.live("saves text once when the connection drops before the agent host hears it was saved", () =>
  Effect.gen(function* () {
    const { client, id, link, release, transcript } = yield* besideAThread(
      "append:first world\nappend:second again",
    )

    yield* transcript(id, saying("Hello"))
    yield* globalTurns(client, saying("Hello"))
    yield* link.allAcknowledged

    yield* link.dropAcknowledgements
    yield* release("first")
    yield* transcript(id, saying("Hello world"))
    yield* globalTurns(client, saying("Hello world"))
    yield* link.drop
    yield* release("second")

    for (const turns of [
      yield* transcript(id, settled(1)),
      yield* globalTurns(client, settled(1)),
    ]) {
      assert.deepStrictEqual(endings(turns), [TurnDone.make({})])
      assert.deepStrictEqual(turns[0]?.parts[0], TextPart.make({ text: "Hello world again" }))
    }
  }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)

it.live(
  "keeps other Threads' Turns running when a Turn the Global chat's agent started arrives twice",
  () =>
    Effect.gen(function* () {
      const { client, id, link, release, transcript } = yield* besideAThread(
        "hold:first\nthen-hold:second",
        "hold:other",
      )

      yield* transcript(id, holding)
      yield* globalTurns(client, holding)
      yield* link.allAcknowledged

      yield* link.dropAcknowledgements
      yield* release("first")
      yield* globalTurns(client, (turns) => turns.length === 2 && holding(turns.slice(1)))
      yield* link.drop
      yield* release("second")

      const own = yield* globalTurns(client, settled(2))
      yield* release("other")
      const other = yield* transcript(id, settled(1))

      assert.deepStrictEqual(endings(other), [TurnDone.make({})])
      assert.deepStrictEqual(endings(own), [TurnDone.make({}), TurnDone.make({})])
    }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)

it.live("recovers text the agent host wrote down but never sent before it died", () =>
  Effect.gen(function* () {
    const { client, home, id, link, release, transcript } = yield* besideAThread(
      "append:first world\nappend:never again",
    )

    yield* transcript(id, saying("Hello"))
    yield* globalTurns(client, saying("Hello"))
    yield* link.allAcknowledged

    yield* link.withhold
    yield* release("first")
    yield* writtenForBoth(home, "PartAppended")
    yield* killHost(home)

    for (const turns of [
      yield* transcript(id, settled(1)),
      yield* globalTurns(client, settled(1)),
    ]) {
      assert.deepStrictEqual(endings(turns), [TurnCutOff.make({})])
      assert.equal(lastText(turns[0])?.text, "Hello world")
    }
  }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)

it.live("cuts off a recovered Turn the agent started, when Glass quit before the host died", () =>
  Effect.gen(function* () {
    const { client, home, id, link, quit, release, restart, transcript } = yield* besideAThread(
      "hold:first\nthen-hold:never",
    )

    yield* transcript(id, holding)
    yield* globalTurns(client, holding)
    yield* link.allAcknowledged

    yield* link.withhold
    yield* release("first")
    yield* writtenForBoth(home, "TurnStarted")
    yield* quit
    yield* killHost(home)
    yield* link.deliver

    const restarted = yield* restart
    const cutOff = [TurnDone.make({}), TurnCutOff.make({})]
    assert.deepStrictEqual(endings(yield* transcript(id, settled(2), restarted)), cutOff)
    assert.deepStrictEqual(endings(yield* globalTurns(restarted, settled(2))), cutOff)
  }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)

it.live(
  "cuts off the Turn the Global chat's agent started when Glass relaunches beside its host",
  () =>
    Effect.gen(function* () {
      const { client, home, id, link, quit, release, restart, transcript } = yield* besideAThread(
        "hold:first\nthen-hold:second",
      )

      yield* transcript(id, holding)
      yield* globalTurns(client, holding)
      yield* link.allAcknowledged

      yield* link.withhold
      yield* release("first")
      yield* writtenForBoth(home, "TurnStarted")
      yield* quit
      yield* link.deliver

      const restarted = yield* restart

      assert.deepStrictEqual(endings(yield* globalTurns(restarted, settled(2))), [
        TurnDone.make({}),
        TurnCutOff.make({}),
      ])

      yield* release("second")
      assert.deepStrictEqual(endings(yield* transcript(id, settled(2), restarted)), [
        TurnDone.make({}),
        TurnDone.make({}),
      ])
    }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)

it.live(
  "starts messages Queued behind Turns that ended before the host died while Glass was closed",
  () =>
    Effect.gen(function* () {
      const { client, home, id, quit, release, restart, send, transcript } =
        yield* besideAThread("hold:first")

      yield* transcript(id, holding)
      yield* globalTurns(client, holding)
      yield* send(id, "Second")
      yield* sendGlobal(client, "Second")

      yield* quit
      yield* release("first")
      yield* writtenForBoth(home, "TurnEnded")
      yield* killHost(home)

      const restarted = yield* restart
      const done = [TurnDone.make({}), TurnDone.make({})]
      assert.deepStrictEqual(endings(yield* transcript(id, settled(2), restarted)), done)
      assert.deepStrictEqual(endings(yield* globalTurns(restarted, settled(2))), done)
    }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)
