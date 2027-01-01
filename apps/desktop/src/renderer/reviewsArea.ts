import {
  NeverLooked,
  PullRequestList,
  PullRequestRef,
  type PullRequestWorkspace,
  referenceKey,
  type Revision,
  sameReference,
  type SinceLooked,
} from "@glass/contracts"
import { linkOptions } from "@tanstack/react-router"
import { Effect, Equal, Fiber, Option, Predicate, Schema, Stream } from "effect"
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity"
import { ActivityRecorder } from "./activity"
import { Backend, backendRuntime, backendRuntimeOf } from "./backend"
import { connectionAtom } from "./connection"
import { reviewedOutAtom } from "./queue"
import { WorkspaceFeedback, type ReloadFeedback } from "./workspaceFeedback"
import { savedDestinationsAtom, savedIn } from "./savedPlace"
import { restoreReviewPosition } from "./reviewPosition"
import { readComparison, sinceLookedAtom } from "./sinceLooked"

interface OpenWorkspace {
  readonly workspace: PullRequestWorkspace
  readonly activity: ActivityRecorder
  readonly feedback: WorkspaceFeedback
}

export type WorkspaceTab = "overview" | "changes" | "files"

export type ChangesOrder = "path" | "tour"

export interface WorkspaceView {
  readonly tab: WorkspaceTab
  readonly file: string | null
  readonly repositoryFile: string | null
  readonly order: ChangesOrder
  readonly sinceLooked: boolean
}

const withFallback = <A extends string>(schema: Schema.Codec<A>, value: NoInfer<A>) =>
  schema.pipe(
    Schema.catchDecoding(() => Effect.succeedSome(value)),
    Schema.withDecodingDefaultKey(Effect.succeed(value)),
  )

export const ListSearch = Schema.Struct({
  list: withFallback(Schema.Literals([...PullRequestList.literals, "queue"]), "queue"),
  view: withFallback(Schema.Literals(["recent", "repository"]), "recent"),
})

export type ListSearch = typeof ListSearch.Type

export type ListView = ListSearch["view"]

export const defaultListSearch = Schema.decodeSync(ListSearch)({})

const PullRequestParams = Schema.Struct({
  owner: Schema.String,
  repo: Schema.String,
  number: Schema.NumberFromString,
}).pipe(Schema.decodeTo(PullRequestRef))

export const decodePullRequestParams = Schema.decodeUnknownOption(PullRequestParams)

const conjunction = new Intl.ListFormat("en", { type: "conjunction" })

interface DiscardPrompt {
  readonly description: string
  readonly answer: (discard: boolean) => void
}

export const discardPromptAtom = Atom.make<DiscardPrompt | null>(null).pipe(Atom.keepAlive)

const confirmDiscarding = (
  registry: AtomRegistry.AtomRegistry,
  lost: ReadonlyArray<string>,
): Effect.Effect<boolean> =>
  lost.length === 0
    ? Effect.succeed(true)
    : Effect.callback<boolean>((resume) => {
        const prompt: DiscardPrompt = {
          description: `${conjunction.format(lost)} will be discarded.`,
          answer: (discard) => {
            registry.set(discardPromptAtom, null)
            resume(Effect.succeed(discard))
          },
        }

        registry.get(discardPromptAtom)?.answer(false)
        registry.set(discardPromptAtom, prompt)

        return Effect.sync(() => {
          if (registry.get(discardPromptAtom) === prompt) registry.set(discardPromptAtom, null)
        })
      })

export const listSearchAtom = Atom.make(defaultListSearch).pipe(Atom.keepAlive)

const defaultWorkspaceView: WorkspaceView = {
  tab: "overview",
  file: null,
  repositoryFile: null,
  order: "path",
  sinceLooked: false,
}

export const workspaceViewAtom = Atom.make(defaultWorkspaceView).pipe(Atom.keepAlive)

export const resumeNoticeAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive)

export const targetAtom = Atom.make<PullRequestRef | null>(null).pipe(Atom.keepAlive)

export const reviewsLinkAtom = Atom.make((get) => {
  const target = get(targetAtom)

  return target === null
    ? linkOptions({ to: "/reviews", search: get(listSearchAtom) })
    : linkOptions({ to: "/reviews/$owner/$repo/$number", params: target })
})

interface OpenRequest {
  readonly ref: PullRequestRef
  readonly loaded?: OpenWorkspace
  readonly previous?: ReloadFeedback
  readonly shown?: Revision
}

const LOADED_TTL = 5 * 60_000

interface Loaded {
  readonly open: OpenWorkspace
  readonly agingSince: number | null
  readonly stale: boolean
}

const loadedAtom = Atom.make<ReadonlyMap<string, Loaded>>(new Map()).pipe(Atom.keepAlive)

const isFresh = ({ agingSince }: Loaded) =>
  agingSince === null || Date.now() - agingSince < LOADED_TTL

const isShown = (registry: AtomRegistry.AtomRegistry, ref: PullRequestRef) => {
  const target = registry.get(targetAtom)

  return target !== null && sameReference(target, ref)
}

const remember = (registry: AtomRegistry.AtomRegistry, ref: PullRequestRef, open: OpenWorkspace) =>
  registry.update(loadedAtom, (loaded) => {
    const target = registry.get(targetAtom)
    const shown = target === null ? null : referenceKey(target)

    const kept = (key: string, entry: Loaded) =>
      key !== referenceKey(ref) &&
      (key === shown || isFresh(entry) || entry.open.feedback.replies.unsent().size > 0)

    const next = new Map(loaded)

    for (const [key, entry] of loaded) {
      if (kept(key, entry)) continue

      entry.open.feedback.dispose()

      next.delete(key)
    }

    const inUse = loaded.get(referenceKey(ref))?.agingSince === null

    next.set(referenceKey(ref), {
      open,
      agingSince: inUse ? null : Date.now(),
      stale: false,
    })

    return next
  })

const recall = (registry: AtomRegistry.AtomRegistry, ref: PullRequestRef) => {
  const loaded = registry.get(loadedAtom).get(referenceKey(ref))

  return loaded !== undefined && !loaded.stale && (isShown(registry, ref) || isFresh(loaded))
    ? loaded.open
    : undefined
}

const showingWhatChanged = (
  workspace: PullRequestWorkspace,
  since: SinceLooked,
  view: WorkspaceView,
  mayChangeTab: boolean,
): WorkspaceView => {
  if (!Predicate.isTagged(since, "Compared")) return { ...view, sinceLooked: false }

  const { files, rewritten } = readComparison(workspace, since)

  const sinceLooked =
    files.length > 0 &&
    !rewritten &&
    view.order === "path" &&
    (view.file === null || files.some(({ path }) => path === view.file))

  const opensChanges = mayChangeTab && sinceLooked && !since.lookedAtThisRevision

  return { ...view, tab: opensChanges ? "changes" : view.tab, sinceLooked }
}

export const openWorkspaceAtom = backendRuntime
  .fn((request: OpenRequest, get) =>
    Effect.gen(function* () {
      const savedDestination = AtomRegistry.getResult(get.registry, savedDestinationsAtom).pipe(
        Effect.map((destinations) => savedIn(destinations, "reviews")),
        Effect.catch(() => Effect.succeed(undefined)),
      )

      const workspace =
        request.loaded === undefined
          ? get
              .stream(connectionAtom)
              .pipe(
                Stream.filter(AsyncResult.isSuccess),
                Stream.runHead,
                Effect.andThen(
                  request.previous === undefined
                    ? loadShared(request.ref, get.registry)
                    : load(request, get.registry),
                ),
              )
          : Effect.succeed(request.loaded)

      const [destination, open] = yield* Effect.all([savedDestination, workspace], {
        concurrency: "unbounded",
      })

      const since = yield* AtomRegistry.getResult(
        get.registry,
        sinceLookedAtom({
          pullRequest: open.workspace.pullRequest.ref,
          revision: open.workspace.revision,
        }),
      ).pipe(Effect.orElseSucceed(() => NeverLooked.make({})))

      void open.activity.opened()

      if (request.previous === undefined) {
        const restored =
          destination === undefined
            ? { view: null, notice: null }
            : restoreReviewPosition(open.workspace, destination)

        const view = restored.view ?? get.registry.get(workspaceViewAtom)

        get.set(
          workspaceViewAtom,
          showingWhatChanged(open.workspace, since, view, restored.view === null),
        )
        get.set(
          resumeNoticeAtom,
          restored.view === null && !Predicate.isTagged(since, "NeverLooked")
            ? null
            : restored.notice,
        )
      } else if (!Equal.equals(request.shown, open.workspace.revision)) {
        const view = get.registry.get(workspaceViewAtom)
        const narrowed = showingWhatChanged(open.workspace, since, { ...view, file: null }, false)

        get.set(
          workspaceViewAtom,
          narrowed.sinceLooked ? narrowed : { ...view, sinceLooked: false },
        )
      }

      return open
    }),
  )
  .pipe(Atom.keepAlive)

const load = (request: OpenRequest, registry: AtomRegistry.AtomRegistry) =>
  Backend.use((backend) => backend.LoadPullRequest({ pullRequest: request.ref })).pipe(
    Effect.map((workspace) => {
      const open = build(workspace, request.previous, registry)

      remember(registry, request.ref, open)

      return open
    }),
  )

const replace = (kept: OpenWorkspace, ref: PullRequestRef, registry: AtomRegistry.AtomRegistry) =>
  kept.feedback
    .prepareReload(
      (lost) => confirmDiscarding(registry, lost),
      (previous) => Effect.asVoid(load({ ref, previous }, registry)),
    )
    .pipe(Effect.map(() => registry.get(loadedAtom).get(referenceKey(ref))?.open ?? kept))

type Loading = Fiber.Fiber<OpenWorkspace, Effect.Error<ReturnType<typeof load>>>

const loadingIn = new WeakMap<AtomRegistry.AtomRegistry, Map<string, Loading>>()

const loadShared = (ref: PullRequestRef, registry: AtomRegistry.AtomRegistry) =>
  Effect.suspend(() => {
    const recalled = recall(registry, ref)

    if (recalled !== undefined) return Effect.succeed(recalled)

    const key = referenceKey(ref)
    const loading = loadingIn.get(registry) ?? new Map<string, Loading>()
    const running = loading.get(key)

    loadingIn.set(registry, loading)

    if (running !== undefined) return Fiber.join(running)

    const kept = registry.get(loadedAtom).get(key)

    return (kept === undefined ? load({ ref }, registry) : replace(kept.open, ref, registry)).pipe(
      Effect.forkDetach,
      Effect.tap((started) =>
        Effect.sync(() => {
          loading.set(key, started)
          started.addObserver(() => loading.delete(key))
        }),
      ),
      Effect.flatMap(Fiber.join),
    )
  })

export const preloadPullRequestAtom = backendRuntime.fn((ref: PullRequestRef, get) =>
  loadShared(ref, get.registry).pipe(Effect.asVoid),
)

const setAgingSince = (
  registry: AtomRegistry.AtomRegistry,
  ref: PullRequestRef,
  agingSince: number | null,
) =>
  registry.update(loadedAtom, (loaded) => {
    const entry = loaded.get(referenceKey(ref))

    return entry === undefined
      ? loaded
      : new Map(loaded).set(referenceKey(ref), { ...entry, agingSince })
  })

export const preloadAtom = Atom.family((ref: PullRequestRef) =>
  backendRuntime.atom((get) => {
    get.addFinalizer(() => setAgingSince(get.registry, ref, Date.now()))

    const markInUse = Effect.sync(() => setAgingSince(get.registry, ref, null))

    return loadShared(ref, get.registry).pipe(
      Effect.tap(markInUse),
      Effect.tapError(() => markInUse),
    )
  }),
)

export const currentWorkspaceAtom = Atom.family((ref: PullRequestRef) =>
  Atom.make((get) => get(loadedAtom).get(referenceKey(ref))?.open),
)

const markStale = (registry: AtomRegistry.AtomRegistry, ref: PullRequestRef) =>
  registry.update(loadedAtom, (loaded) => {
    const entry = loaded.get(referenceKey(ref))

    return entry === undefined
      ? loaded
      : new Map(loaded).set(referenceKey(ref), { ...entry, stale: true })
  })

export const reloadPreloaded = async (registry: AtomRegistry.AtomRegistry, ref: PullRequestRef) => {
  const openInReviews = Option.isSome(AsyncResult.value(registry.get(openWorkspaceAtom)))

  if (isShown(registry, ref) && openInReviews) await reloadPullRequest(registry)
  else markStale(registry, ref)

  registry.refresh(preloadAtom(ref))
}

export const openPullRequest = (registry: AtomRegistry.AtomRegistry, ref: PullRequestRef) => {
  if (isShown(registry, ref)) return

  const loaded = recall(registry, ref)

  if (loaded === undefined) markStale(registry, ref)

  registry.set(targetAtom, ref)
  registry.set(reviewedOutAtom, null)
  registry.set(workspaceViewAtom, defaultWorkspaceView)
  registry.set(resumeNoticeAtom, null)
  registry.set(openWorkspaceAtom, Atom.Reset)

  if (loaded === undefined) return registry.set(openWorkspaceAtom, { ref })

  registry.set(openWorkspaceAtom, { ref, loaded })
}

export const retryOpen = (registry: AtomRegistry.AtomRegistry) => {
  const target = registry.get(targetAtom)

  if (target !== null) registry.set(openWorkspaceAtom, { ref: target })
}

export const reloadPullRequest = async (registry: AtomRegistry.AtomRegistry) => {
  const target = registry.get(targetAtom)
  const current = Option.getOrNull(AsyncResult.value(registry.get(openWorkspaceAtom)))

  if (target === null || current === null) return

  const cancellation = new AbortController()
  const stop = registry.subscribe(targetAtom, () => cancellation.abort())

  try {
    await Effect.runPromiseExit(
      current.feedback.prepareReload(
        (lost) => confirmDiscarding(registry, lost),
        (previous) =>
          Effect.gen(function* () {
            registry.set(openWorkspaceAtom, {
              ref: target,
              previous,
              shown: current.workspace.revision,
            })
            yield* AtomRegistry.getResult(registry, openWorkspaceAtom, { suspendOnWaiting: true })
          }),
      ),
      { signal: cancellation.signal },
    )
  } finally {
    stop()
  }
}

export const leftPullRequestRoute = (
  current: { readonly routeId: string; readonly params: unknown },
  next: { readonly routeId: string; readonly params: unknown },
) => {
  if (current.routeId !== "/reviews/$owner/$repo/$number") return false

  if (next.routeId !== "/reviews/$owner/$repo/$number") return true

  const from = decodePullRequestParams(current.params)
  const to = decodePullRequestParams(next.params)

  return Option.isSome(from) && Option.isSome(to) && !sameReference(from.value, to.value)
}

export const leavesPullRequest = (
  registry: AtomRegistry.AtomRegistry,
  next: { readonly routeId: string; readonly params: unknown },
) => {
  const target = registry.get(targetAtom)

  if (target === null) return false

  if (next.routeId === "/reviews/") return true

  return (
    next.routeId === "/reviews/$owner/$repo/$number" &&
    Option.exists(decodePullRequestParams(next.params), (ref) => !sameReference(ref, target))
  )
}

export const confirmLeave = async (registry: AtomRegistry.AtomRegistry) => {
  const current = Option.getOrNull(AsyncResult.value(registry.get(openWorkspaceAtom)))

  if (current === null) return true

  return Effect.runPromise(
    current.feedback.prepareLeave((lost) => confirmDiscarding(registry, lost)),
  )
}

export const closePullRequest = (registry: AtomRegistry.AtomRegistry) => {
  registry.set(targetAtom, null)
  registry.set(reviewedOutAtom, null)
  registry.set(openWorkspaceAtom, Atom.Reset)
}

const build = (
  workspace: PullRequestWorkspace,
  previous: OpenRequest["previous"],
  registry: AtomRegistry.AtomRegistry,
): OpenWorkspace => {
  const runtime = backendRuntimeOf(registry)
  const activity = new ActivityRecorder(workspace, runtime)

  return {
    workspace,
    activity,
    feedback: new WorkspaceFeedback(workspace, registry, activity.record, previous),
  }
}
