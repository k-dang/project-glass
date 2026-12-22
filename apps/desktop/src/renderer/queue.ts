import {
  type PullRequestRef,
  type QueueAddition,
  type QueuedPullRequest,
  referenceKey,
  referenceText,
} from "@glass/contracts"
import { Effect, Exit, Option, Stream } from "effect"
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity"
import { toast } from "@/components/ui/toast"
import {
  Backend,
  type BackendError,
  backendRuntime,
  backendRuntimeOf,
  backendReachableAtom,
  watchBackend,
} from "./backend"
import { describeError, problemOf, problemText, streamProblem } from "./problems"
import { documentVisibleAtom } from "./documentVisible"
import { pullRequestRowId, recentAtom, withRecent } from "./recentRows"

export const savedQueueAtom = watchBackend((backend) => backend.WatchQueue()).pipe(Atom.keepAlive)

export const reviewedOutAtom = Atom.make<{
  readonly ref: PullRequestRef
  readonly position: number
} | null>(null).pipe(Atom.keepAlive)

export const queuePosition = (registry: AtomRegistry.AtomRegistry, ref: PullRequestRef) => {
  const entries = Option.getOrElse(AsyncResult.value(registry.get(savedQueueAtom)), () => [])

  const position = entries.findIndex(
    (queued) => referenceKey(queued.pullRequest.ref) === referenceKey(ref),
  )

  return position === -1 ? null : { ref, position }
}

export const refreshQueueAtom = backendRuntime.fn(() =>
  Backend.use((backend) => backend.RefreshQueue()),
)

const refreshProblemAtom = backendRuntime
  .atom((get) => {
    if (!get(documentVisibleAtom) || !get(backendReachableAtom)) return Stream.never

    get.mount(refreshQueueAtom)

    const focus = () => {
      if (document.visibilityState === "visible" && !get.once(refreshQueueAtom).waiting) {
        get.set(refreshQueueAtom, undefined)
      }
    }

    window.addEventListener("focus", focus)
    get.addFinalizer(() => window.removeEventListener("focus", focus))

    return Stream.unwrap(Backend.useSync((backend) => backend.WatchQueueRefresh()))
  })
  .pipe(Atom.setIdleTTL(0))

export const queueRefreshProblemAtom = Atom.make((get) => {
  const result = get(refreshProblemAtom)

  if (AsyncResult.isFailure(result)) return streamProblem(result.cause)

  return AsyncResult.isSuccess(result) && result.value !== null
    ? describeError(result.value)
    : undefined
}).pipe(Atom.setIdleTTL(0))

export const watchedQueueAtom = Atom.make((get) => {
  get(queueRefreshProblemAtom)

  return get(savedQueueAtom)
})

const rememberLastAdded = (registry: AtomRegistry.AtomRegistry, { added }: QueueAddition) => {
  const last = added.at(-1)

  if (last !== undefined) registry.update(recentAtom, withRecent(pullRequestRowId(last)))
}

export const addToQueueAtom = backendRuntime.fn((references: ReadonlyArray<PullRequestRef>, get) =>
  Backend.use((backend) => backend.AddToQueue({ references })).pipe(
    Effect.tap((addition) => Effect.sync(() => rememberLastAdded(get.registry, addition))),
  ),
)

const conjunction = new Intl.ListFormat("en", { type: "conjunction" })

export const describeAddition = ({ added, alreadyQueued, notFound }: QueueAddition) => {
  const already =
    alreadyQueued.length === 0
      ? []
      : [
          added.length === 0 && notFound.length === 0
            ? "Already queued"
            : `${alreadyQueued.length} already queued`,
        ]

  const missing =
    notFound.length === 0
      ? []
      : [`Couldn't find ${conjunction.format(notFound.map(referenceText))}`]

  return [...already, ...missing].join(" · ")
}

const change = async <A>(
  registry: AtomRegistry.AtomRegistry,
  call: (backend: Backend["Service"]) => Effect.Effect<A, BackendError>,
  failed: string,
) => {
  const exit = await backendRuntimeOf(registry).runPromiseExit(Backend.use(call))

  if (Exit.isSuccess(exit)) return exit.value

  toast({ type: "error", title: failed, description: problemText(problemOf(exit.cause)) })

  return null
}

const queuedTitle = ({ added }: QueueAddition) => {
  const [first] = added

  if (first === undefined) return null

  return added.length === 1 ? `Queued ${referenceText(first)}` : `Queued ${added.length} PRs`
}

export const addToQueue = async (
  registry: AtomRegistry.AtomRegistry,
  references: ReadonlyArray<PullRequestRef>,
  viewQueue: () => void,
) => {
  const addition = await change(
    registry,
    (backend) => backend.AddToQueue({ references }),
    `Couldn't queue ${conjunction.format(references.map(referenceText))}`,
  )

  if (addition === null) return

  rememberLastAdded(registry, addition)

  const title = queuedTitle(addition)
  const note = describeAddition(addition)

  toast({
    type: title === null ? "info" : "success",
    title: title ?? note,
    description: title === null || note === "" ? undefined : note,
    action: { label: "View Queue", onAction: viewQueue },
  })
}

export const removeFromQueue = async (
  registry: AtomRegistry.AtomRegistry,
  reference: PullRequestRef,
) => {
  const removed = await change(
    registry,
    (backend) => backend.RemoveFromQueue({ reference }),
    `Couldn't remove ${referenceText(reference)}`,
  )

  if (removed === null) return

  toast({
    type: "info",
    title: "Removed from the Queue",
    description: referenceText(removed.pullRequest.ref),
    action: { label: "Undo", onAction: () => void restore(registry, removed) },
  })
}

const restore = (registry: AtomRegistry.AtomRegistry, queued: QueuedPullRequest) =>
  change(
    registry,
    (backend) => backend.RestoreToQueue({ queued }),
    `Couldn't put ${referenceText(queued.pullRequest.ref)} back`,
  )
