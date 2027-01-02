import {
  type PullRequestRef,
  type ReviewQueueAddition,
  type QueuedPullRequest,
  referenceText,
  sameReference,
} from "@glass/contracts"
import { Effect, Option, Stream } from "effect"
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity"
import { toast } from "@/components/ui/toast"
import { Backend, backendRuntime, backendReachableAtom, watchBackend } from "./backend"
import { changeOrToast } from "./changeOrToast"
import { describeError, streamProblem } from "./problems"
import { documentVisibleAtom } from "./documentVisible"
import { pullRequestRowId, recentAtom, withRecent } from "./recentRows"

export const savedReviewQueueAtom = watchBackend((backend) => backend.WatchReviewQueue()).pipe(
  Atom.keepAlive,
)

export const reviewedOutAtom = Atom.make<{
  readonly ref: PullRequestRef
  readonly position: number
} | null>(null).pipe(Atom.keepAlive)

export const reviewQueuePosition = (registry: AtomRegistry.AtomRegistry, ref: PullRequestRef) => {
  const entries = Option.getOrElse(AsyncResult.value(registry.get(savedReviewQueueAtom)), () => [])

  const position = entries.findIndex((queued) => sameReference(queued.pullRequest.ref, ref))

  return position === -1 ? null : { ref, position }
}

export const refreshReviewQueueAtom = backendRuntime.fn(() =>
  Backend.use((backend) => backend.RefreshReviewQueue()),
)

const refreshProblemAtom = backendRuntime
  .atom((get) => {
    if (!get(documentVisibleAtom) || !get(backendReachableAtom)) return Stream.never

    get.mount(refreshReviewQueueAtom)

    const focus = () => {
      if (document.visibilityState === "visible" && !get.once(refreshReviewQueueAtom).waiting) {
        get.set(refreshReviewQueueAtom, undefined)
      }
    }

    window.addEventListener("focus", focus)
    get.addFinalizer(() => window.removeEventListener("focus", focus))

    return Stream.unwrap(Backend.useSync((backend) => backend.WatchReviewQueueRefresh()))
  })
  .pipe(Atom.setIdleTTL(0))

export const reviewQueueRefreshProblemAtom = Atom.make((get) => {
  const result = get(refreshProblemAtom)

  if (AsyncResult.isFailure(result)) return streamProblem(result.cause)

  return AsyncResult.isSuccess(result) && result.value !== null
    ? describeError(result.value)
    : undefined
}).pipe(Atom.setIdleTTL(0))

export const watchedReviewQueueAtom = Atom.make((get) => {
  get(reviewQueueRefreshProblemAtom)

  return get(savedReviewQueueAtom)
})

const rememberLastAdded = (registry: AtomRegistry.AtomRegistry, { added }: ReviewQueueAddition) => {
  const last = added.at(-1)

  if (last !== undefined) registry.update(recentAtom, withRecent(pullRequestRowId(last)))
}

export const addToReviewQueueAtom = backendRuntime.fn(
  (references: ReadonlyArray<PullRequestRef>, get) =>
    Backend.use((backend) => backend.AddToReviewQueue({ references })).pipe(
      Effect.tap((addition) => Effect.sync(() => rememberLastAdded(get.registry, addition))),
    ),
)

const conjunction = new Intl.ListFormat("en", { type: "conjunction" })

export const describeAddition = ({ added, alreadyQueued, notFound }: ReviewQueueAddition) => {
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

const queuedTitle = ({ added }: ReviewQueueAddition) => {
  const [first] = added

  if (first === undefined) return null

  return added.length === 1 ? `Queued ${referenceText(first)}` : `Queued ${added.length} PRs`
}

export const addToReviewQueue = async (
  registry: AtomRegistry.AtomRegistry,
  references: ReadonlyArray<PullRequestRef>,
  viewReviewQueue: () => void,
) => {
  const addition = await changeOrToast(
    registry,
    (backend) => backend.AddToReviewQueue({ references }),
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
    action: { label: "View Review queue", onAction: viewReviewQueue },
  })
}

export const removeFromReviewQueue = async (
  registry: AtomRegistry.AtomRegistry,
  reference: PullRequestRef,
) => {
  const removed = await changeOrToast(
    registry,
    (backend) => backend.RemoveFromReviewQueue({ reference }),
    `Couldn't remove ${referenceText(reference)}`,
  )

  if (removed === null) return

  toast({
    type: "info",
    title: "Removed from the Review queue",
    description: referenceText(removed.pullRequest.ref),
    action: { label: "Undo", onAction: () => void restore(registry, removed) },
  })
}

const restore = (registry: AtomRegistry.AtomRegistry, queued: QueuedPullRequest) =>
  changeOrToast(
    registry,
    (backend) => backend.RestoreToReviewQueue({ queued }),
    `Couldn't put ${referenceText(queued.pullRequest.ref)} back`,
  )
