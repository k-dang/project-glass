import {
  emptyTranscript,
  FollowedRepository,
  LocalFolder,
  LocalRepository,
  StatusChanged,
  TextPart,
  TranscriptSnapshot,
  StandingSettled,
  StandingWorking,
  Thread,
  ThreadsListed,
  ThreadsRemoved,
  threadChanges,
  threadLists,
} from "@glass/contracts"
import { DateTime, Deferred, Effect, Exit, Option, Predicate, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { eventually } from "../../test/eventually"
import { backendReachableAtom } from "./backend"
import { expect, it, onTestFinished, vi } from "vite-plus/test"
import { standingOf, threadFields } from "../../test/thread"
import { testRegistry } from "../../test/testBackend"
import { toast } from "@/components/ui/toast"
import {
  cachedTranscriptAtom,
  createThread,
  removeSettledThreads,
  repositoryName,
  startingThreadsAtom,
  threadsAtom,
  threadStandingsAtom,
  transcriptAtom,
} from "./threadsArea"

// oxlint-disable-next-line vitest/no-restricted-vi-methods -- The atoms call toast directly, and no Toaster is mounted to show it.
vi.mock("@/components/ui/toast", () => ({ toast: vi.fn<typeof toast>() }))

const threadOf = (id: string, name: string) => new Thread({ ...threadFields, id, name })

it("names a repository on GitHub by owner and name, and any other folder by its own name", () => {
  const greeter = new FollowedRepository({ owner: "octo-org", repo: "greeter" })
  expect(repositoryName(greeter)).toBe("octo-org/greeter")
  expect(repositoryName(new LocalRepository({ path: "C:\\code\\journal" }))).toBe("journal")
  expect(repositoryName(new LocalFolder({ path: "/home/me/Notes" }))).toBe("Notes")
})

it("sends only what changed and rebuilds each list, keeping unchanged Threads' objects", async () => {
  const first = [threadOf("b", "agent/b"), threadOf("a", "agent/a")]
  const same = [threadOf("b", "agent/b"), threadOf("a", "agent/a")]
  const started = [threadOf("c", "agent/c"), ...same]

  const renamed = [
    threadOf("c", "agent/c"),
    threadOf("b", "agent/renamed"),
    threadOf("a", "agent/a"),
  ]

  const archived = [renamed[0]!, renamed[1]!]

  const changes = await Effect.runPromise(
    Stream.make(first, same, started, renamed, archived).pipe(threadChanges, Stream.runCollect),
  )

  expect(
    changes.map((change) =>
      Predicate.isTagged(change, "Listed")
        ? ["Listed", change.threads.map(({ id }) => id)]
        : ["Changed", change.changed.map(({ id }) => id), change.removed],
    ),
  ).toEqual([
    ["Listed", ["b", "a"]],
    ["Changed", ["c"], []],
    ["Changed", ["b"], []],
    ["Changed", [], ["a"]],
  ])

  const lists = await Effect.runPromise(
    Stream.fromIterable(changes).pipe(threadLists, Stream.runCollect),
  )

  expect(lists.map((list) => list.map(({ name }) => name))).toEqual([
    ["agent/b", "agent/a"],
    ["agent/c", "agent/b", "agent/a"],
    ["agent/c", "agent/renamed", "agent/a"],
    ["agent/c", "agent/renamed"],
  ])
  expect(lists[1]?.[1]).toBe(first[0])
  expect(lists[2]?.[2]).toBe(first[1])
})

it("replaces the list with a whole list, so a Thread gone while it wasn't watched doesn't linger", async () => {
  const kept = threadOf("a", "agent/a")
  const gone = threadOf("b", "agent/b")

  const lists = await Effect.runPromise(
    Stream.make(
      ThreadsListed.make({ threads: [gone, kept] }),
      ThreadsListed.make({ threads: [threadOf("a", "agent/a")] }),
    ).pipe(threadLists, Stream.runCollect),
  )

  expect(lists[1]).toEqual([kept])
  expect(lists[1]?.[0]).toBe(kept)
})

it("reports failures alongside removed and skipped Settled Threads", async () => {
  const result = new ThreadsRemoved({ removed: ["a"], kept: [], skipped: ["b"], failed: ["c"] })

  const registry = testRegistry({
    handlers: { RemoveSettledThreads: () => Effect.succeed(result) },
  })

  await removeSettledThreads(
    registry,
    ["a", "b", "c"].map((id) => threadOf(id, id)),
    false,
  )

  expect(toast).toHaveBeenCalledWith({
    type: "error",
    title: "Settled Threads: 1 removed, 1 skipped, 1 failed",
  })
})

it("counts a Thread as starting until its standing is known", async () => {
  const slow = threadOf("slow", "agent/slow")
  const quick = threadOf("quick", "agent/quick")
  const slowStanding = Deferred.makeUnsafe<void>()
  const quickOnly = [standingOf(quick, StandingWorking.make({}))]
  const both = [...quickOnly, standingOf(slow, StandingWorking.make({}))]

  const registry = testRegistry({
    handlers: {
      CreateThread: ({ message }) => Effect.succeed(message === "slow" ? slow : quick),
      WatchThreads: () => Stream.make(ThreadsListed.make({ threads: [slow, quick] })),
      WatchTranscript: () => Stream.make(TranscriptSnapshot.make(emptyTranscript)),
      WatchThreadStandings: () =>
        Stream.concat(
          Stream.make(quickOnly),
          Stream.fromEffect(Effect.as(Deferred.await(slowStanding), both)),
        ),
    },
  })

  const start = (message: string) =>
    createThread(registry, {
      message,
      images: [],
      place: threadFields.place,
      checkout: threadFields.checkout,
      harness: threadFields.harness,
      model: threadFields.model,
      effort: threadFields.effort,
      permissionMode: "default",
      localSkills: false,
    })

  const startingIds = () => registry.get(startingThreadsAtom).map(({ threadId }) => threadId)

  const starting = start("slow")
  await eventually(() => expect(startingIds()).toEqual([slow.id]))
  await start("quick")
  expect(startingIds()).toEqual([slow.id])

  Deferred.doneUnsafe(slowStanding, Exit.void)
  await starting
  expect(startingIds()).toEqual([])
})

it("keeps the objects of Turns and parts that didn't change when a transcript is watched again", async () => {
  const sentAt = DateTime.makeUnsafe("2026-12-26T12:00:00Z")

  const turn = (id: string, ...texts: ReadonlyArray<string>) => ({
    id,
    message: "Go on",
    images: [],
    context: null,
    feedback: [],
    sentAt: DateTime.makeUnsafe(DateTime.toEpochMillis(sentAt)),
    ended: null,
    parts: texts.map((text) => TextPart.make({ text })),
  })

  const snapshot = (...turns: ReadonlyArray<ReturnType<typeof turn>>) =>
    TranscriptSnapshot.make({ turns, queued: [], status: null })

  let closed = 0

  const snapshots = [
    snapshot(turn("a", "Done"), turn("b", "First", "Sec")),
    snapshot(turn("a", "Done"), turn("b", "First", "Second")),
  ]

  const registry = testRegistry({
    handlers: {
      WatchTranscript: () =>
        Stream.make(snapshots.shift()!).pipe(
          Stream.concat(Stream.never),
          Stream.ensuring(
            Effect.sync(() => {
              closed++
            }),
          ),
        ),
    },
  })

  const turns = () =>
    Option.getOrUndefined(AsyncResult.value(registry.get(cachedTranscriptAtom("task"))))?.turns

  onTestFinished(registry.mount(cachedTranscriptAtom("task")))
  const leave = registry.mount(transcriptAtom("task"))
  await eventually(() => expect(turns()).toHaveLength(2))
  const before = turns()!

  leave()
  await eventually(() => expect(closed).toBe(1))
  onTestFinished(registry.mount(transcriptAtom("task")))
  await eventually(() => expect(turns()?.[1]?.parts[1]).toEqual(TextPart.make({ text: "Second" })))

  const after = turns()!
  expect(after[0]).toBe(before[0])
  expect(after[1]).not.toBe(before[1])
  expect(after[1]?.parts[0]).toBe(before[1]?.parts[0])
})

it("keeps the open Thread visible until its subscriptions reconnect with fresh data", async () => {
  const id = "task"
  const transcript = transcriptAtom(id)
  let returned = false
  let opened = 0
  let closed = 0

  const live = <A>(updates: Stream.Stream<A>) => {
    opened++

    return updates.pipe(
      Stream.concat(Stream.never),
      Stream.ensuring(
        Effect.sync(() => {
          closed++
        }),
      ),
    )
  }

  const registry = testRegistry({
    handlers: {
      WatchThreads: () =>
        live(
          Stream.make(
            ThreadsListed.make({ threads: [threadOf(id, returned ? "Named" : "Starting")] }),
          ),
        ),
      WatchThreadStandings: () =>
        live(
          Stream.make([
            {
              threadId: id,
              standing: returned
                ? StandingSettled.make({ ended: null, unseen: false })
                : StandingWorking.make({}),
            },
          ]),
        ),
      WatchTranscript: () =>
        live(
          Stream.make(
            TranscriptSnapshot.make(emptyTranscript),
            StatusChanged.make({ status: returned ? "Fresh" : "First" }),
          ),
        ),
    },
  })

  registry.mount(threadsAtom)
  registry.mount(threadStandingsAtom)
  registry.mount(transcript)

  const current = () => [
    Option.getOrUndefined(AsyncResult.value(registry.get(threadsAtom)))?.[0]?.name,
    Option.getOrUndefined(AsyncResult.value(registry.get(threadStandingsAtom)))?.get(id)?._tag,
    Option.getOrUndefined(AsyncResult.value(registry.get(transcript)))?.status,
  ]

  const original = ["Starting", "Working", "First"]
  await eventually(() => expect(current()).toEqual(original))

  registry.set(backendReachableAtom, false)
  await eventually(() => expect(closed).toBe(3))
  expect(current()).toEqual(original)
  returned = true
  registry.set(backendReachableAtom, true)

  await eventually(() => expect(current()).toEqual(["Named", "Settled", "Fresh"]))
  expect(opened).toBe(6)
})

it("closes WatchTranscript on unmount while keeping a cached snapshot for instant revisit", async () => {
  const id = "revisit-task"
  const transcript = transcriptAtom(id)
  const cached = cachedTranscriptAtom(id)
  const freshSnapshot = Deferred.makeUnsafe<void>()
  let opened = 0
  let closed = 0

  const registry = testRegistry({
    handlers: {
      WatchTranscript: () => {
        const visit = ++opened

        const updates =
          visit === 1
            ? Stream.make(
                TranscriptSnapshot.make(emptyTranscript),
                StatusChanged.make({ status: "First" }),
              )
            : Stream.fromEffect(
                Deferred.await(freshSnapshot).pipe(
                  Effect.as(TranscriptSnapshot.make({ ...emptyTranscript, status: "Fresh" })),
                ),
              )

        return updates.pipe(
          Stream.concat(Stream.never),
          Stream.ensuring(
            Effect.sync(() => {
              closed++
            }),
          ),
        )
      },
    },
  })

  const unmountFirst = registry.mount(transcript)

  await eventually(() =>
    expect(Option.getOrUndefined(AsyncResult.value(registry.get(transcript)))?.status).toBe(
      "First",
    ),
  )
  expect(opened).toBe(1)
  expect(closed).toBe(0)

  unmountFirst()

  await eventually(() => expect(closed).toBe(1))
  expect(Option.getOrUndefined(AsyncResult.value(registry.get(cached)))?.status).toBe("First")

  const unmountSecond = registry.mount(transcript)
  const immediate = registry.get(transcript)

  expect(Option.getOrUndefined(AsyncResult.value(immediate))?.status).toBe("First")
  expect(immediate.waiting).toBe(true)
  await eventually(() => expect(opened).toBe(2))

  Deferred.doneUnsafe(freshSnapshot, Exit.void)

  await eventually(() =>
    expect(Option.getOrUndefined(AsyncResult.value(registry.get(transcript)))?.status).toBe(
      "Fresh",
    ),
  )

  unmountSecond()
  await eventually(() => expect(closed).toBe(2))
})
