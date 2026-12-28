import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { afterAll, assert, it } from "@effect/vitest"
import { AgentStatusesChanged, defaultHarnessSettings, turnedOff } from "@glass/contracts"
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Queue,
  Result,
  Stream,
  SubscriptionRef,
} from "effect"
import { TestClock } from "effect/testing"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type {
  HarnessSession,
  PiHarnessAdapter,
  SessionCopy,
  SessionStart,
  StartedSession,
} from "./adapter"
import { HostThreads, releaseIdleAfter } from "./HostThreads"
import { fixedHarnesses } from "../../test/hostHarnesses"
import { until } from "../../test/until"
import { HostGlassTools } from "./HostGlassTools"
import { HostHarnesses } from "./HostHarnesses"
import { Journal, JournalBudget } from "./Journal"
import {
  HostThreadError,
  type GlassToolsAccess,
  type ThreadStart,
  type HostEvent,
  type SkillSource,
  type ThreadStarted,
} from "./protocol"
import type { DeliveredTurn } from "./deliveredMessage"
import { Input, machine } from "./piTurn"
import { runTurns } from "./turnLoop"
import { overBudget } from "./turnPhase"
import { asWritten } from "../prompt"

const startupFailed = new HostThreadError({
  message: "The Thread's Agent harness did not start.",
})

interface Handshake {
  readonly entered: Deferred.Deferred<void>
  readonly release: Deferred.Deferred<void>
  readonly cleaning: Deferred.Deferred<void>
  readonly finishCleanup: Deferred.Deferred<void>
  readonly closed: Deferred.Deferred<void>
  readonly exit: Deferred.Deferred<void>
  readonly failure?: HostThreadError
  readonly commands?: HarnessSession["commands"]
}

const handshake = ({
  failure,
  holdCleanup = false,
}: { readonly failure?: HostThreadError | undefined; readonly holdCleanup?: boolean } = {}) =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const cleaning = yield* Deferred.make<void>()
    const finishCleanup = yield* Deferred.make<void>()
    const closed = yield* Deferred.make<void>()
    const exit = yield* Deferred.make<void>()
    const gates = { entered, release, cleaning, finishCleanup, closed, exit }

    if (!holdCleanup) yield* Deferred.succeed(finishCleanup, undefined)

    if (failure === undefined) return gates satisfies Handshake

    return { ...gates, failure } satisfies Handshake
  })

const folders = mkdtempSync(join(tmpdir(), "glass-host-threads-"))

afterAll(() => rmSync(folders, { recursive: true, force: true }))

const request = (threadId: string): ThreadStart => ({
  threadId,
  harness: "pi",
  folder: join(folders, threadId),
  review: null,
  lead: false,
  hasCheckout: true,
  sideChatOf: null,
  skills: [],
})

const session = (
  exit: Deferred.Deferred<void>,
  commands: HarnessSession["commands"] = Effect.succeed([{ name: "running", description: "" }]),
): HarnessSession => ({
  configure: () => Effect.void,
  startTurn: () => Effect.succeed("taken"),
  steer: () => Effect.void,
  stopTurn: () => Effect.succeed(false),
  stopBackgroundTask: () => Effect.void,
  answer: () => Effect.void,
  commands,
  closed: Deferred.await(exit),
  stopped: Deferred.isDone(exit),
  runningTurn: Effect.succeed(null),
})

const hosted = Effect.gen(function* () {
  const pending = yield* Queue.unbounded<Handshake>()
  let opened = 0
  let live = 0
  let peak = 0
  let listed = 0
  const accesses: Array<GlassToolsAccess> = []
  const instructed: Array<string> = []

  const startSession = () =>
    Effect.gen(function* () {
      const next = yield* Queue.take(pending)

      opened += 1
      live += 1
      peak = Math.max(peak, live)

      yield* Effect.addFinalizer(() =>
        Deferred.succeed(next.cleaning, undefined).pipe(
          Effect.andThen(Deferred.await(next.finishCleanup)),
          Effect.andThen(
            Effect.sync(() => {
              live -= 1
            }),
          ),
          Effect.andThen(Deferred.succeed(next.closed, undefined)),
          Effect.asVoid,
        ),
      )
      yield* Deferred.succeed(next.entered, undefined)
      yield* Deferred.await(next.release)

      if (next.failure !== undefined) return yield* Effect.fail(next.failure)

      return session(next.exit, next.commands)
    })

  const adapter = {
    models: Effect.never,
    commands: () =>
      Effect.sync(() => {
        listed += 1

        return [{ name: "fresh", description: "" }]
      }),
    start: ({ tools, instructions }) => {
      accesses.push(tools)
      instructed.push(instructions)

      return startSession()
    },
    startReview: startSession,
    startGlobalChat: startSession,
  } satisfies PiHarnessAdapter

  const context = yield* Layer.build(
    HostThreads.layer.pipe(
      Layer.provideMerge(fixedHarnesses({ "claude-code": adapter, pi: adapter, codex: adapter })),
      Layer.provideMerge(HostGlassTools.layer),
      Layer.provideMerge(Journal.layer),
      Layer.provide(NodeFileSystem.layer),
    ),
  )

  const threads = yield* HostThreads.pipe(Effect.provideContext(context))
  const glassTools = Context.get(context, HostGlassTools)
  yield* glassTools.listening(0)

  return {
    threads,
    credentials: () =>
      accesses.flatMap(({ bearer }) => Option.toArray(glassTools.authenticate(bearer))),
    offer: (next: Handshake) => Queue.offer(pending, next).pipe(Effect.asVoid),
    instructed,
    opened: () => opened,
    peak: () => peak,
    listed: () => listed,
  }
})

const release = (gate: Handshake) => Deferred.succeed(gate.release, undefined)

it.live(
  "leaves the user's own folder alone and asks for no Report there, even once it has git",
  () =>
    Effect.gen(function* () {
      const host = yield* hosted
      const gate = yield* handshake()
      yield* host.offer(gate)
      yield* release(gate)

      const start = { ...request("users-folder"), hasCheckout: false }
      mkdirSync(join(start.folder, ".git"), { recursive: true })
      yield* host.threads.start(start)

      assert.deepStrictEqual(readdirSync(start.folder), [".git"])
      assert.notInclude(host.instructed[0], "write_report")
    }),
)

it.live.each([
  {
    linked: ".glass",
    link: (folder: string, outside: string) =>
      symlinkSync(outside, join(folder, ".glass"), "junction"),
  },
  {
    linked: ".glass/.gitignore",
    link: (folder: string, outside: string) => {
      mkdirSync(join(folder, ".glass"))
      symlinkSync(join(outside, ".gitignore"), join(folder, ".glass", ".gitignore"))
    },
  },
  {
    linked: ".glass/.gitignore, to a file that doesn't exist",
    link: (folder: string, outside: string) => {
      mkdirSync(join(folder, ".glass"))
      symlinkSync(join(outside, "new"), join(folder, ".glass", ".gitignore"))
    },
  },
])("writes nothing outside the folder when its branch links $linked, and says why", ({ link }) =>
  Effect.gen(function* () {
    const host = yield* hosted
    const start = request(crypto.randomUUID())
    const outside = join(folders, crypto.randomUUID())
    mkdirSync(start.folder)
    mkdirSync(outside)
    writeFileSync(join(outside, ".gitignore"), "precious")
    link(start.folder, outside)

    const gate = yield* handshake()
    yield* host.offer(gate)
    yield* release(gate)
    const outcome = yield* Effect.result(host.threads.start(start))

    assert.deepStrictEqual(readdirSync(outside), [".gitignore"])
    assert.equal(readFileSync(join(outside, ".gitignore"), "utf8"), "precious")
    assert.isTrue(Result.isFailure(outcome))
    assert.include(String(Result.isFailure(outcome) && outcome.failure.message), "is a link")
    assert.equal(host.opened(), 0)
  }),
)

it.live("starts another Thread while one's Agent harness is still starting", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const held = yield* handshake()
    const other = yield* handshake()

    yield* host.offer(held)

    const starting = yield* Effect.forkChild(host.threads.start(request("a")), {
      startImmediately: true,
    })

    yield* Deferred.await(held.entered)

    yield* host.offer(other)
    yield* release(other)

    const otherStart = yield* Effect.forkChild(host.threads.start(request("b")), {
      startImmediately: true,
    })

    yield* Deferred.await(other.entered)
    yield* Fiber.join(otherStart)
    assert.equal(host.opened(), 2)
    assert.equal(host.peak(), 2)

    yield* release(held)
    yield* Fiber.join(starting)
    assert.equal(host.opened(), 2)
  }),
)

it.live("gives a Thread's agent a credential that says whether the Thread is a Lead", () =>
  Effect.gen(function* () {
    const host = yield* hosted

    for (const start of [{ ...request("lead"), lead: true }, request("ordinary")]) {
      const gates = yield* handshake()
      yield* host.offer(gates)
      yield* release(gates)
      yield* host.threads.start(start)
    }

    assert.deepStrictEqual(
      host.credentials().map(({ threadId, lead }) => ({ threadId, lead })),
      [
        { threadId: "lead", lead: true },
        { threadId: "ordinary", lead: false },
      ],
    )
  }),
)

it.live("lists a running Thread's commands from its own Agent harness, not a fresh one", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const running = yield* handshake()

    yield* host.offer(running)
    yield* release(running)
    yield* host.threads.start(request("a"))

    const listed = (threadId: string | null) =>
      host.threads
        .commands({ harness: "pi", folder: request("a").folder, skills: [], threadId })
        .pipe(Effect.map((commands) => commands.map(({ name }) => name)))

    assert.deepStrictEqual(yield* listed("a"), ["running"])
    assert.deepStrictEqual(yield* listed(null), ["fresh"])

    yield* Deferred.succeed(running.exit, undefined)
    assert.deepStrictEqual(yield* listed("a"), ["fresh"])
  }),
)

const greetPack = (contents: string): SkillSource => ({
  name: "team",
  skills: [
    {
      name: "greet",
      files: [
        { path: "SKILL.md", executable: false, contents: new TextEncoder().encode(contents) },
      ],
    },
  ],
})

it.live(
  "reuses a fresh command listing until the harness, folder, skills, skill files, or extension files change",
  () =>
    Effect.gen(function* () {
      const host = yield* hosted
      const folder = request("a").folder
      const other = request("b").folder
      mkdirSync(folder, { recursive: true })
      mkdirSync(other, { recursive: true })

      const listed = (
        harness: "pi" | "claude-code",
        skills: ReadonlyArray<SkillSource> = [],
        listedFolder = folder,
      ) =>
        host.threads
          .commands({ harness, folder: listedFolder, skills, threadId: null })
          .pipe(Effect.map((commands) => commands.map(({ name }) => name)))

      assert.deepStrictEqual(yield* listed("pi"), ["fresh"])
      assert.equal(host.listed(), 1)

      assert.deepStrictEqual(yield* listed("pi"), ["fresh"])
      assert.equal(host.listed(), 1)

      assert.deepStrictEqual(yield* listed("pi", [greetPack("hello")]), ["fresh"])
      assert.equal(host.listed(), 2)

      assert.deepStrictEqual(yield* listed("pi", [greetPack("hello")]), ["fresh"])
      assert.equal(host.listed(), 2)

      assert.deepStrictEqual(yield* listed("pi", [greetPack("hello")], other), ["fresh"])
      assert.equal(host.listed(), 3)

      assert.deepStrictEqual(yield* listed("claude-code"), ["fresh"])
      assert.equal(host.listed(), 4)

      mkdirSync(join(folder, ".agents", "skills", "notes"), { recursive: true })
      writeFileSync(
        join(folder, ".agents", "skills", "notes", "SKILL.md"),
        "---\nname: notes\ndescription: Take notes.\n---\n",
      )

      assert.deepStrictEqual(yield* listed("pi"), ["fresh"])
      assert.equal(host.listed(), 5)

      mkdirSync(join(folder, ".pi", "extensions"), { recursive: true })
      writeFileSync(join(folder, ".pi", "extensions", "hello.ts"), "export default () => {}\n")

      assert.deepStrictEqual(yield* listed("pi"), ["fresh"])
      assert.equal(host.listed(), 6)
    }),
)

it.live("lists a fresh harness again after a configured pi extension file changes", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const folder = request("configured").folder
    const custom = join(folder, "custom-command.ts")
    mkdirSync(join(folder, ".pi"), { recursive: true })
    writeFileSync(custom, "export default () => {}\n")
    writeFileSync(join(folder, ".pi", "settings.json"), JSON.stringify({ extensions: [custom] }))

    const listed = () =>
      host.threads
        .commands({ harness: "pi", folder, skills: [], threadId: null })
        .pipe(Effect.map((commands) => commands.map(({ name }) => name)))

    assert.deepStrictEqual(yield* listed(), ["fresh"])
    assert.equal(host.listed(), 1)

    assert.deepStrictEqual(yield* listed(), ["fresh"])
    assert.equal(host.listed(), 1)

    writeFileSync(custom, "export default () => { /* edited */ }\n")

    assert.deepStrictEqual(yield* listed(), ["fresh"])
    assert.equal(host.listed(), 2)
  }),
)

it.live("lists a fresh harness again after a local pi package index changes", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const folder = request("local-package").folder
    const local = join(folder, "custom-extension")
    mkdirSync(join(folder, ".pi"), { recursive: true })
    mkdirSync(local, { recursive: true })
    writeFileSync(join(local, "index.ts"), "export default () => {}\n")
    writeFileSync(join(folder, ".pi", "settings.json"), JSON.stringify({ packages: [local] }))

    const listed = () =>
      host.threads
        .commands({ harness: "pi", folder, skills: [], threadId: null })
        .pipe(Effect.map((commands) => commands.map(({ name }) => name)))

    assert.deepStrictEqual(yield* listed(), ["fresh"])
    assert.equal(host.listed(), 1)

    assert.deepStrictEqual(yield* listed(), ["fresh"])
    assert.equal(host.listed(), 1)

    writeFileSync(join(local, "index.ts"), "export default () => { /* edited */ }\n")

    assert.deepStrictEqual(yield* listed(), ["fresh"])
    assert.equal(host.listed(), 2)
  }),
)

it.live("lists a fresh harness again after its adapter is remade", () =>
  Effect.gen(function* () {
    let listed = 0

    const adapter = (): PiHarnessAdapter => ({
      models: Effect.never,
      commands: () =>
        Effect.sync(() => {
          listed += 1

          return [{ name: `fresh-${listed}`, description: "" }]
        }),
      start: () => Effect.die("This test does not start Threads"),
      startReview: () => Effect.die("This test does not start reviews"),
      startGlobalChat: () => Effect.die("This test does not start the global chat"),
    })

    const context = yield* Layer.build(
      HostThreads.layer.pipe(
        Layer.provideMerge(
          HostHarnesses.make(
            () =>
              Effect.sync(() => ({ "claude-code": adapter(), pi: adapter(), codex: adapter() })),
            defaultHarnessSettings,
          ),
        ),
        Layer.provideMerge(HostGlassTools.layer),
        Layer.provideMerge(Journal.layer),
        Layer.provide(NodeFileSystem.layer),
      ),
    )

    const threads = yield* HostThreads.pipe(Effect.provideContext(context))
    const harnesses = Context.get(context, HostHarnesses)
    yield* Context.get(context, HostGlassTools).listening(0)

    const listing = () =>
      threads
        .commands({ harness: "pi", folder: request("a").folder, skills: [], threadId: null })
        .pipe(Effect.map((commands) => commands.map(({ name }) => name)))

    assert.deepStrictEqual(yield* listing(), ["fresh-1"])
    assert.deepStrictEqual(yield* listing(), ["fresh-1"])
    assert.equal(listed, 1)

    yield* harnesses.configure(
      { ...defaultHarnessSettings, pi: { enabled: true, command: "other-pi" } },
      "changed",
    )

    assert.deepStrictEqual(yield* listing(), ["fresh-2"])
    assert.equal(listed, 2)
  }),
)

it.live("retires a Thread only once its harness has answered a command listing", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const asked = yield* Deferred.make<void>()
    const answer = yield* Deferred.make<void>()
    const gates = yield* handshake()

    const running = {
      ...gates,
      commands: Deferred.succeed(asked, undefined).pipe(
        Effect.andThen(Deferred.await(answer)),
        Effect.andThen(Deferred.isDone(gates.cleaning)),
        Effect.map((closing) => [{ name: closing ? "closing" : "running", description: "" }]),
      ),
    }

    yield* host.offer(running)
    yield* release(running)
    yield* host.threads.start(request("a"))

    const listing = yield* Effect.forkChild(
      host.threads.commands({
        harness: "pi",
        folder: request("a").folder,
        skills: [],
        threadId: "a",
      }),
      { startImmediately: true },
    )

    yield* Deferred.await(asked)

    const stopping = yield* Effect.forkChild(host.threads.stop("a"), { startImmediately: true })

    yield* Deferred.succeed(answer, undefined)
    assert.deepStrictEqual(
      (yield* Fiber.join(listing)).map(({ name }) => name),
      ["running"],
    )

    yield* Fiber.join(stopping)
    assert.isTrue(yield* Deferred.isDone(running.closed))
  }),
)

it.live("removes a running Thread while another's Agent harness is still starting", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const running = yield* handshake()
    const held = yield* handshake()

    yield* host.offer(running)
    yield* release(running)
    yield* host.threads.start(request("b"))
    assert.equal(host.opened(), 1)

    yield* host.offer(held)

    const starting = yield* Effect.forkChild(host.threads.start(request("a")), {
      startImmediately: true,
    })

    yield* Deferred.await(held.entered)

    const stopping = yield* Effect.forkChild(host.threads.stop("b"), {
      startImmediately: true,
    })

    yield* Deferred.await(running.closed)
    yield* Fiber.join(stopping)

    yield* release(held)
    yield* Fiber.join(starting)
    assert.equal(host.opened(), 2)
  }),
)

it.live("closes a running Thread's Agent harness while another's is still starting", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const running = yield* handshake()
    const held = yield* handshake()

    yield* host.offer(running)
    yield* release(running)
    yield* host.threads.start(request("b"))
    assert.equal(host.opened(), 1)

    yield* host.offer(held)

    const starting = yield* Effect.forkChild(host.threads.start(request("a")), {
      startImmediately: true,
    })

    yield* Deferred.await(held.entered)

    yield* Deferred.succeed(running.exit, undefined)
    yield* Deferred.await(running.closed)

    const again = yield* handshake()
    yield* host.offer(again)
    yield* release(again)
    yield* host.threads.start(request("b"))
    assert.equal(host.opened(), 3)

    yield* release(held)
    yield* Fiber.join(starting)
    assert.equal(host.opened(), 3)
  }),
)

it.live("removes a Thread only after its startup has registered the Agent harness", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const first = yield* handshake()

    yield* host.offer(first)

    const starting = yield* Effect.forkChild(host.threads.start(request("a")), {
      startImmediately: true,
    })

    yield* Deferred.await(first.entered)

    const stopping = yield* Effect.forkChild(host.threads.stop("a"), {
      startImmediately: true,
    })

    yield* release(first)
    yield* Fiber.join(starting)
    assert.equal(host.opened(), 1)
    yield* Fiber.join(stopping)
    yield* Deferred.await(first.closed)

    const again = yield* handshake()
    yield* host.offer(again)
    yield* release(again)
    yield* host.threads.start(request("a"))
    assert.equal(host.opened(), 2)
  }),
)

const queuedStart = (
  failure: HostThreadError | undefined,
  leave: (
    starting: Fiber.Fiber<ThreadStarted, HostThreadError>,
    gate: Handshake,
  ) => Effect.Effect<void, HostThreadError | ThreadStarted>,
) =>
  Effect.gen(function* () {
    const host = yield* hosted
    const held = yield* handshake({ failure })
    const waiter = yield* handshake()

    yield* host.offer(held)

    const starting = yield* Effect.forkChild(host.threads.start(request("a")), {
      startImmediately: true,
    })

    yield* Deferred.await(held.entered)

    yield* host.offer(waiter)

    const waiting = yield* Effect.forkChild(host.threads.start(request("a")), {
      startImmediately: true,
    })

    yield* leave(starting, held)
    yield* Deferred.await(waiter.entered)

    const third = yield* handshake()
    yield* host.offer(third)

    const again = yield* Effect.forkChild(host.threads.start(request("a")), {
      startImmediately: true,
    })

    yield* Effect.yieldNow
    assert.isFalse(yield* Deferred.isDone(third.entered))

    yield* release(waiter)
    yield* Fiber.join(waiting)
    yield* Fiber.join(again)
    assert.equal(host.opened(), 2)
    assert.equal(host.peak(), 1)
  })

it.live("runs a startup queued behind a failed one alone, starting no second Agent harness", () =>
  queuedStart(startupFailed, (starting, gate) =>
    release(gate).pipe(
      Effect.andThen(Fiber.join(starting).pipe(Effect.flip)),
      Effect.tap((error) => Effect.sync(() => assert.strictEqual(error, startupFailed))),
      Effect.asVoid,
    ),
  ),
)

it.live(
  "runs a startup queued behind an interrupted one alone, starting no second Agent harness",
  () => queuedStart(undefined, (starting) => Fiber.interrupt(starting)),
)

const BUDGET = 1_000

const hostWith = (
  startSession: (start: SessionStart & { readonly copy?: SessionCopy }) => StartedSession,
  budget?: number,
) =>
  Effect.gen(function* () {
    const adapter: PiHarnessAdapter = {
      models: Effect.never,
      commands: () => Effect.die("This test does not list commands"),
      start: startSession,
      startReview: startSession,
      startGlobalChat: startSession,
    }

    const context = yield* Layer.build(
      HostThreads.layer.pipe(
        Layer.provideMerge(fixedHarnesses({ "claude-code": adapter, pi: adapter, codex: adapter })),
        Layer.provideMerge(HostGlassTools.layer),
        Layer.provideMerge(Journal.layer),
        Layer.provide(NodeFileSystem.layer),
        Layer.provide(budget === undefined ? Layer.empty : Layer.succeed(JournalBudget, budget)),
      ),
    )

    const threads = yield* HostThreads.pipe(Effect.provideContext(context))
    yield* Context.get(context, HostGlassTools).listening(0)
    yield* threads.start(request("a"))

    return {
      threads,
      harnesses: Context.get(context, HostHarnesses),
      journal: yield* Journal.pipe(Effect.provideContext(context)),
    }
  })

const looped = (budget?: number) =>
  Effect.gen(function* () {
    const inbox = yield* Queue.unbounded<Input>()
    const reporting = yield* Deferred.make<(event: HostEvent) => Effect.Effect<void>>()

    const startSession = ({ report, turnChanged }: SessionStart) =>
      Effect.gen(function* () {
        yield* Deferred.succeed(reporting, report)

        const turns = yield* runTurns({
          harness: "pi",
          machine,
          events: Stream.fromQueue(inbox),
          report,
          turnChanged,
          cancel: () => Effect.succeed({ steers: [], others: [] }),
          withdraw: () => Effect.void,
        })

        return {
          ...session(yield* Deferred.make<void>()),
          startTurn: (turnId: string, sent: DeliveredTurn) =>
            turns.begin(turnId, sent).pipe(Effect.as("taken" as const)),
        }
      })

    const host = yield* hostWith(startSession, budget)

    return {
      ...host,
      report: yield* Deferred.await(reporting),
      offer: (input: Input) => Queue.offer(inbox, input),
    }
  })

const notify = (text: string) =>
  Input.Event({
    event: { type: "extension_ui_request", id: "note", method: "notify", message: text },
  })

const accepted = Input.Accepted({ turnId: "turn-1", handled: true })

const go = { message: "Go", images: [], context: null, prompt: asWritten("Go") }

const defaults = { model: null, effort: null, permissionMode: null }

const endingOf = (journal: Journal["Service"], turnId: string) =>
  until(
    journal
      .watch(journal.host, 0)
      .pipe(
        Stream.map(({ event }) =>
          Predicate.isTagged(event, "TurnEnded") && event.turnId === turnId
            ? event.ended.ending
            : null,
        ),
      ),
    Predicate.isNotNull,
    `Turn ${turnId} ended`,
  )

it.effect("stops a Turn once the journal passes its budget, keeping everything it wrote", () =>
  Effect.gen(function* () {
    const { threads, journal, offer } = yield* looped(BUDGET)

    yield* threads.startTurn("a", "turn-1", go, defaults)
    yield* offer(notify("a".repeat(BUDGET * 2)))
    yield* offer(accepted)

    assert.deepStrictEqual(yield* endingOf(journal, "turn-1"), overBudget)

    const kept = yield* journal.watch(journal.host, 0).pipe(Stream.take(2), Stream.runCollect)

    assert.deepStrictEqual(
      kept.map(({ event }) => event._tag),
      ["PartSet", "TurnEnded"],
    )
  }).pipe(Effect.scoped),
)

it.effect("keeps to the budget for a later Turn after going over it while idle", () =>
  Effect.gen(function* () {
    const { threads, journal, report, offer } = yield* looped(BUDGET)

    yield* report(AgentStatusesChanged.make({ agentStatuses: ["a".repeat(BUDGET * 2)] }))
    yield* threads.startTurn("a", "turn-1", go, defaults)
    yield* offer(notify("a"))
    yield* offer(accepted)

    assert.deepStrictEqual(yield* endingOf(journal, "turn-1"), overBudget)
  }).pipe(Effect.scoped),
)

it.live("starts a stopped Thread again only after its old Agent harness is cleaned up", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const old = yield* handshake({ holdCleanup: true })
    const again = yield* handshake()

    yield* host.offer(old)
    yield* release(old)
    yield* host.threads.start(request("a"))
    assert.equal(host.opened(), 1)

    const stopping = yield* Effect.forkChild(host.threads.stop("a"), {
      startImmediately: true,
    })

    yield* Deferred.await(old.cleaning)

    yield* host.offer(again)
    yield* release(again)

    const starting = yield* Effect.forkChild(host.threads.start(request("a")), {
      startImmediately: true,
    })

    yield* Deferred.succeed(old.finishCleanup, undefined)
    yield* Fiber.join(stopping)
    yield* Fiber.join(starting)
    assert.equal(host.opened(), 2)
    assert.equal(host.peak(), 1)
  }),
)

it.live("starts an exited Thread again only after its old Agent harness is cleaned up", () =>
  Effect.gen(function* () {
    const host = yield* hosted
    const old = yield* handshake({ holdCleanup: true })
    const again = yield* handshake()

    yield* host.offer(old)
    yield* release(old)
    yield* host.threads.start(request("a"))
    assert.equal(host.opened(), 1)

    yield* host.offer(again)
    yield* release(again)
    yield* Deferred.succeed(old.exit, undefined)

    const restarting = yield* Effect.forkChild(host.threads.start(request("a")), {
      startImmediately: true,
    })

    yield* Deferred.await(old.cleaning)
    assert.isFalse(yield* Deferred.isDone(again.entered))

    yield* Deferred.succeed(old.finishCleanup, undefined)
    yield* Fiber.join(restarting)
    assert.equal(host.opened(), 2)
    assert.equal(host.peak(), 1)
  }),
)

it.effect("keeps the harness's own Turn running when it refuses Glass's Turn", () =>
  Effect.gen(function* () {
    const { threads, offer } = yield* looped()
    yield* offer(Input.Event({ event: { type: "agent_start" } }))

    const own = yield* until(
      SubscriptionRef.changes(threads.runningTurns).pipe(Stream.map((turns) => turns.get("a"))),
      Predicate.isNotUndefined,
    )

    const refused = yield* threads.startTurn("a", "turn-1", go, defaults).pipe(Effect.flip)

    assert.deepInclude(refused, {
      message: "The Thread is still working on a Turn.",
      agentBusy: true,
    })
    assert.deepStrictEqual(yield* SubscriptionRef.get(threads.runningTurns), new Map([["a", own]]))
  }).pipe(Effect.scoped),
)

it.effect("refuses a running Thread's next Turn once its harness is turned off", () =>
  Effect.gen(function* () {
    const { threads, harnesses } = yield* looped()

    yield* harnesses.configure(
      { ...defaultHarnessSettings, pi: { enabled: false, command: "pi" } },
      "changed",
    )

    const refused = yield* threads.startTurn("a", "turn-1", go, defaults).pipe(Effect.flip)

    assert.equal(refused.message, turnedOff("pi"))
  }).pipe(Effect.scoped),
)

it.effect("forgets a Thread's running Turn once its harness is removed", () =>
  Effect.gen(function* () {
    const { threads } = yield* looped()

    yield* threads.startTurn("a", "turn-1", go, defaults)
    assert.deepStrictEqual(
      yield* SubscriptionRef.get(threads.runningTurns),
      new Map([["a", "turn-1"]]),
    )

    yield* threads.stop("a")
    assert.deepStrictEqual(yield* SubscriptionRef.get(threads.runningTurns), new Map())
  }).pipe(Effect.scoped),
)

it.effect("a Thread cannot retire while its session is accepting a Turn", () =>
  Effect.gen(function* () {
    const accepting = yield* Deferred.make<void>()
    const accept = yield* Deferred.make<void>()
    const events: Array<string> = []

    const { threads } = yield* hostWith(() =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => events.push("retired")))

        return {
          ...session(Deferred.makeUnsafe<void>()),
          startTurn: () =>
            Deferred.succeed(accepting, undefined).pipe(
              Effect.andThen(Deferred.await(accept)),
              Effect.andThen(Effect.sync(() => events.push("accepted"))),
              Effect.as("taken" as const),
            ),
        }
      }),
    )

    const start = yield* Effect.forkChild(threads.startTurn("a", "turn-1", go, defaults))
    yield* Deferred.await(accepting)
    const stop = yield* Effect.forkChild(threads.stop("a"), { startImmediately: true })

    yield* Deferred.succeed(accept, undefined)
    yield* Fiber.join(start)
    yield* Fiber.join(stop)
    assert.deepStrictEqual(events, ["accepted", "retired"])
  }).pipe(Effect.scoped),
)

it.effect("finishes starting a Turn that Glass stops waiting for", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const delivering = yield* Deferred.make<void>()
    let delivered = false

    const { threads } = yield* hostWith(() =>
      Effect.succeed({
        ...session(Deferred.makeUnsafe<void>()),
        startTurn: () =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(delivering)),
            Effect.andThen(
              Effect.sync(() => {
                delivered = true

                return "taken" as const
              }),
            ),
          ),
      }),
    )

    const starting = yield* threads.startTurn("a", "turn-1", go, defaults).pipe(Effect.forkChild)

    yield* Deferred.await(entered)

    const interrupting = yield* Fiber.interrupt(starting).pipe(
      Effect.forkChild({ startImmediately: true }),
    )

    yield* Deferred.succeed(delivering, undefined)
    yield* Fiber.join(interrupting)

    assert.isTrue(delivered)
  }).pipe(Effect.scoped),
)

const recordedSessions = Effect.gen(function* () {
  const sessions = yield* Queue.unbounded<{
    readonly hooks: SessionStart
    readonly closed: Deferred.Deferred<void>
  }>()

  let opened = 0

  const { threads } = yield* hostWith((hooks) =>
    Effect.gen(function* () {
      opened += 1
      const closed = yield* Deferred.make<void>()
      yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined))
      yield* Queue.offer(sessions, { hooks, closed })

      return session(yield* Deferred.make<void>())
    }),
  )

  return { threads, next: Queue.take(sessions), opened: () => opened }
})

it.effect("releases an idle Thread's Agent harness, and starts it again when asked", () =>
  Effect.gen(function* () {
    const { threads, next, opened } = yield* recordedSessions
    const first = yield* next

    yield* first.hooks.turnChanged("turn-1")
    yield* first.hooks.turnChanged(null)
    yield* TestClock.adjust(releaseIdleAfter)
    yield* Deferred.await(first.closed)

    yield* threads.start(request("a"))
    assert.equal(opened(), 2)
    yield* next
  }).pipe(Effect.scoped),
)

it.effect("keeps a Thread's Agent harness while a Turn or background work runs", () =>
  Effect.gen(function* () {
    const { threads, next, opened } = yield* recordedSessions
    const first = yield* next

    yield* first.hooks.turnChanged("turn-1")
    yield* TestClock.adjust(releaseIdleAfter)
    yield* first.hooks.turnChanged(null)
    yield* first.hooks.workingChanged(true)
    yield* TestClock.adjust(releaseIdleAfter)

    yield* threads.start(request("a"))
    assert.equal(opened(), 1)

    yield* first.hooks.workingChanged(false)
    yield* TestClock.adjust(releaseIdleAfter)
    yield* Deferred.await(first.closed)
  }).pipe(Effect.scoped),
)

it.effect("waits a full idle period again once Glass starts a running Thread", () =>
  Effect.gen(function* () {
    const { threads, next, opened } = yield* recordedSessions
    const first = yield* next

    yield* TestClock.adjust(Duration.subtract(releaseIdleAfter, Duration.seconds(1)))
    yield* threads.start(request("a"))
    assert.equal(opened(), 1)
    yield* TestClock.adjust(Duration.seconds(1))

    yield* threads.start(request("a"))
    assert.equal(opened(), 1)
    assert.isFalse(yield* Deferred.isDone(first.closed))

    yield* TestClock.adjust(releaseIdleAfter)
    yield* Deferred.await(first.closed)
  }).pipe(Effect.scoped),
)

const sideChat: ThreadStart = { ...request("side"), sideChatOf: "a" }

const besideTurn2 = (
  open: (opened: number, session: HarnessSession) => StartedSession,
  startTurn: HarnessSession["startTurn"] = () => Effect.succeed("taken"),
) =>
  Effect.gen(function* () {
    let opened = 0

    const { threads } = yield* hostWith(({ copy }) =>
      Effect.gen(function* () {
        const exit = yield* Deferred.make<void>()

        if (copy === undefined)
          return {
            ...session(exit),
            runningTurn: Effect.succeed({ id: "turn-2", mark: "entry" }),
          }

        opened += 1

        if (opened === 1) yield* copy.leavesOut((yield* copy.runningTurn)?.id ?? null)

        return yield* open(opened, { ...session(exit), startTurn })
      }),
    )

    return { threads, opened: () => opened }
  })

it.effect("names the Turn a side chat's copy left out until the side chat has taken a Turn", () =>
  Effect.gen(function* () {
    const failure = new HostThreadError({ message: "Not delivered" })

    const outcomes = [
      Effect.fail(failure),
      Effect.succeed("notTaken" as const),
      Effect.succeed("taken" as const),
    ]

    const { threads, opened } = yield* besideTurn2(
      (_opened, side) => Effect.succeed(side),
      () => outcomes.shift() ?? Effect.die("No outcome left"),
    )

    const deliver = threads.startTurn("side", "side-1", go, defaults)

    assert.deepStrictEqual(yield* threads.start(sideChat), { leftOut: "turn-2" })
    assert.deepStrictEqual(yield* threads.start(sideChat), { leftOut: "turn-2" })
    assert.strictEqual(yield* deliver.pipe(Effect.flip), failure)
    assert.deepStrictEqual(yield* threads.start(sideChat), { leftOut: "turn-2" })
    yield* deliver
    assert.deepStrictEqual(yield* threads.start(sideChat), { leftOut: "turn-2" })
    yield* deliver
    assert.deepStrictEqual(yield* threads.start(sideChat), { leftOut: null })
    assert.equal(opened(), 1)
  }).pipe(Effect.scoped),
)

it.effect("still names the left-out Turn once a side chat's saved copy opens again", () =>
  Effect.gen(function* () {
    const { threads, opened } = yield* besideTurn2((times, side) =>
      times === 1 ? Effect.fail(startupFailed) : Effect.succeed(side),
    )

    assert.strictEqual(yield* threads.start(sideChat).pipe(Effect.flip), startupFailed)
    assert.deepStrictEqual(yield* threads.start(sideChat), { leftOut: "turn-2" })
    yield* threads.stop("side")
    assert.deepStrictEqual(yield* threads.start(sideChat), { leftOut: "turn-2" })
    assert.equal(opened(), 3)
  }).pipe(Effect.scoped),
)

it.effect("a side chat's copy waits until its Thread's session has answered a Turn", () =>
  Effect.gen(function* () {
    const accepting = yield* Deferred.make<void>()
    const accept = yield* Deferred.make<void>()
    const reading = yield* Deferred.make<void>()
    let mark: string | null = null

    const { threads } = yield* hostWith(({ copy }) =>
      Effect.gen(function* () {
        const exit = yield* Deferred.make<void>()

        if (copy !== undefined) {
          yield* Deferred.succeed(reading, undefined)
          const beside = yield* copy.runningTurn
          yield* copy.leavesOut(beside?.mark ?? null)

          return session(exit)
        }

        return {
          ...session(exit),
          runningTurn: Effect.sync(() => ({ id: "turn-1", mark })),
          startTurn: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(accepting, undefined)
              yield* Deferred.await(accept)
              mark = "entry-1"

              return "taken" as const
            }),
        }
      }),
    )

    const sending = yield* Effect.forkChild(threads.startTurn("a", "turn-1", go, defaults))
    yield* Deferred.await(accepting)
    const starting = yield* Effect.forkChild(threads.start(sideChat))
    yield* Deferred.await(reading)
    yield* Deferred.succeed(accept, undefined)

    assert.deepStrictEqual(yield* Fiber.join(starting), { leftOut: "entry-1" })
    yield* Fiber.join(sending)
  }).pipe(Effect.scoped),
)
