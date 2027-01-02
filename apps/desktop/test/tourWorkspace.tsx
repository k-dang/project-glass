import {
  type AgentReview,
  type ChangedFile,
  type EngineSettings,
  FollowedRepository,
  PullRequestRef,
  Revision,
  Thread,
  type Tour,
  TourFailure,
  type TourState,
  type Turn,
} from "@glass/contracts"
import { RegistryContext } from "@effect/atom-react"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent, { PointerEventsCheckLevel } from "@testing-library/user-event"
import { Effect, Layer, Predicate, Schema } from "effect"
import { vi } from "vite-plus/test"
import { Toaster } from "../src/renderer/components/ui/toast"
import { App } from "../src/renderer/App"
import { backendLayerAtom } from "../src/renderer/backend"
import {
  type AgentFailure,
  agentFailure,
  type AgentTask,
  AgentRunners,
  type FakeChangedFile,
  type FakePullRequest,
  type TourAnswer,
} from "../../server/test/desktopTests"
import { emptyCheckouts } from "../../server/test/scriptedCheckouts"
import { until } from "../../server/test/until"
import { renderedRegistry } from "./registry"
import { threadFields, turnEvents } from "./thread"
import {
  callBackend,
  type Client,
  FakeGitHub,
  fakePullRequest,
  type Handlers,
  next,
  passThrough,
  seedAgentReview,
  seedPullRequestJob,
  seedReviewedRevision,
  seedThreads,
  seedTour,
  seedTranscript,
  testLayer,
} from "./testBackend"
import { pullRequestRef } from "./workspace"

await import("../src/renderer/PullRequestPage")

const giveDiffScrollersAViewport = () =>
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const panel = this.parentElement

    return (this.classList.contains("overflow-auto") &&
      this.closest('[aria-label="Tour Chapters"]') !== null) ||
      (panel?.getAttribute("role") === "tabpanel" && panel.lastElementChild === this)
      ? new DOMRect(0, 0, 1000, 10_000)
      : new DOMRect()
  })

export const resetTourWorkspace = () => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, "", "#/")
}

type Runner = Effect.Success<ReturnType<(typeof AgentRunners.Service)["select"]>>

interface Waiting<A> {
  readonly settle: (result: Effect.Effect<A, AgentFailure>) => void
}

const waitIn = <Item,>(queue: Array<Item>, item: Item) => {
  queue.push(item)

  return Effect.sync(() => {
    queue.splice(queue.indexOf(item), 1)
  })
}

const agentRunners = () => {
  const selecting: Array<Waiting<Runner> & { readonly settings: EngineSettings }> = []
  const running: Array<Waiting<unknown>> = []

  const runner = (engine: EngineSettings): Runner => ({
    run: <A,>(task: AgentTask<A>) =>
      Effect.callback<A, AgentFailure>((resume) =>
        waitIn(running, {
          settle: (result) =>
            resume(
              Effect.flatMap(result, (answer) =>
                Effect.orDie(Schema.decodeUnknownEffect(task.answer)(answer)),
              ).pipe(
                Effect.mapError((failure) => agentFailure(failure.reason, failure.message, engine)),
              ),
            ),
        }),
      ),
  })

  return {
    layer: Layer.succeed(
      AgentRunners,
      AgentRunners.of({
        select: (settings) =>
          Effect.callback<Runner, AgentFailure>((resume) =>
            waitIn(selecting, { settings, settle: resume }),
          ),
      }),
    ),
    ready: async () => {
      const { settings, settle } = await next(selecting)
      settle(Effect.succeed(runner(settings)))
    },
    refuse: async (reason: AgentFailure["reason"], message: string) => {
      const { settle } = await next(selecting)
      settle(Effect.fail(agentFailure(reason, message)))
    },
    answer: async (answer: TourAnswer) => {
      const { settle } = await next(running)
      settle(Effect.succeed(answer))
    },
    fail: async (reason: AgentFailure["reason"], message: string) => {
      const { settle } = await next(running)
      settle(Effect.fail(agentFailure(reason, message)))
    },
  }
}

const fakeChangedFile = (file: ChangedFile, viewed: boolean): FakeChangedFile => {
  const changed: FakeChangedFile = {
    path: file.path,
    status: "modified",
    additions: file.additions,
    deletions: file.deletions,
    viewerViewedState: viewed ? "VIEWED" : "UNVIEWED",
  }

  return Predicate.isTagged(file.patch, "TextPatch")
    ? { ...changed, patch: file.patch.hunks }
    : changed
}

const seedReview = (review: AgentReview, turns: ReadonlyArray<Turn>) =>
  Effect.gen(function* () {
    yield* seedAgentReview(pullRequestRef, review)

    yield* seedThreads([
      new Thread({
        ...threadFields,
        id: review.threadId,
        name: "Agent review",
        checkout: {
          ...threadFields.checkout,
          repository: new FollowedRepository({
            owner: pullRequestRef.owner,
            repo: pullRequestRef.repo,
          }),
        },
        forReview: true,
      }),
    ])

    yield* seedReviewedRevision(review.threadId, pullRequestRef, review.revision)

    yield* seedTranscript(review.threadId, turns.flatMap(turnEvents))
  })

const revisionOf = (pullRequest: FakePullRequest) =>
  new Revision({ base: pullRequest.base.sha, head: pullRequest.head.sha })

const commitsOf = (paths: ReadonlyArray<string>) => {
  const filesOf = (contents: string) => Object.fromEntries(paths.map((path) => [path, contents]))

  return { base: { sha: "b0", files: filesOf("b\n") }, head: { sha: "h1", files: filesOf("B\n") } }
}

const tourJob = (client: Client, pullRequest: PullRequestRef, status: TourState["job"]["status"]) =>
  until(
    client.WatchTour({ pullRequest }),
    ({ job }) => job.status === status,
    `a ${status} Tour job`,
  )

const queuedBehind = (others: ReadonlyArray<PullRequestRef>, client: Client) =>
  Effect.gen(function* () {
    yield* client.SetReviewQueueWork({ feature: "tours", enabled: true })
    yield* client.AddToReviewQueue({ references: others })
    yield* Effect.forEach(others, (other) => tourJob(client, other, "writing"))
    yield* client.AddToReviewQueue({ references: [pullRequestRef] })
    yield* tourJob(client, pullRequestRef, "waiting")
  })

export const writeOnPi = (client: Client) =>
  client.SetEngineSettings({
    feature: "tours",
    engineSettings: { harness: "pi", model: "openai/gpt-test", effort: null },
  })

export const mountTourWorkspace = (
  options: {
    readonly files?: ReadonlyArray<ChangedFile>
    readonly viewedPaths?: ReadonlyArray<string>
    readonly tour?: (current: Revision) => Tour
    readonly tourFailure?: TourFailure
    readonly waiting?: boolean
    readonly agentReview?: (current: Revision) => AgentReview
    readonly reviewThreadTurns?: ReadonlyArray<Turn>
    readonly sinceLooked?: Handlers["WatchSinceLooked"]
    readonly setup?: (client: Client) => Effect.Effect<unknown, unknown>
  } = {},
) => {
  giveDiffScrollersAViewport()

  const files = options.files ?? []
  const viewedPaths = new Set(options.viewedPaths)
  const runners = agentRunners()

  const others = options.waiting
    ? [43, 44].map(
        (number) =>
          new PullRequestRef({ owner: pullRequestRef.owner, repo: pullRequestRef.repo, number }),
      )
    : []

  const write = vi.fn<Handlers["WriteTour"]>(passThrough)

  const cancel = vi.fn<Handlers["CancelTour"]>(passThrough)

  const sendMessage = vi.fn<Handlers["SendMessage"]>(() => Effect.void)

  const layer = testLayer({
    checkouts: emptyCheckouts,
    seed: Effect.gen(function* () {
      const github = yield* FakeGitHub

      const pullRequest = github.seedPullRequest({
        owner: pullRequestRef.owner,
        repo: pullRequestRef.repo,
        number: pullRequestRef.number,
        title: "Greet the world",
        ...commitsOf(files.map(({ path }) => path)),
        changedFiles: files.map((file) => fakeChangedFile(file, viewedPaths.has(file.path))),
      })

      const current = revisionOf(pullRequest)

      for (const { owner, repo, number } of others)
        github.seedPullRequest({ owner, repo, number, ...commitsOf(["greet.ts"]) })

      if (options.tour !== undefined) yield* seedTour(pullRequestRef, options.tour(current))

      if (options.tourFailure !== undefined)
        yield* seedPullRequestJob("tour", pullRequestRef, {
          status: "failed",
          failure: options.tourFailure,
        })

      if (options.agentReview !== undefined)
        yield* seedReview(options.agentReview(current), options.reviewThreadTurns ?? [])
    }),
    agentRunners: runners.layer,
    setup: (client) =>
      Effect.gen(function* () {
        if (others.length > 0) yield* queuedBehind(others, client)

        if (options.setup !== undefined) yield* options.setup(client)
      }),
    handlers: {
      WriteTour: write,
      CancelTour: cancel,
      SendMessage: sendMessage,
      ...(options.sinceLooked && { WatchSinceLooked: options.sinceLooked }),
    },
  })

  const registry = renderedRegistry([[backendLayerAtom, layer]])

  window.history.replaceState(null, "", "#/reviews/octo-org/hello-world/42")
  render(
    <RegistryContext.Provider value={registry}>
      <App />
      <Toaster />
    </RegistryContext.Provider>,
  )

  return {
    write,
    cancel,
    sendMessage,
    runners,
    pullRequest: () => callBackend(registry, () => fakePullRequest()),
    revision: () => callBackend(registry, () => Effect.map(fakePullRequest(), revisionOf)),
    user: userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never }),
  }
}

export const changes = () => screen.getByRole("tabpanel", { name: "Changes" })

export const fileOrder = () =>
  within(changes())
    .getAllByRole("checkbox", { name: /^Viewed: / })
    .map((box) => box.getAttribute("aria-label")!.slice("Viewed: ".length))

export const chapter = (name: string) => within(changes()).getByRole("region", { name })

export const openTourOrder = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("tab", { name: "Changes" }))
  await user.click(await screen.findByRole("button", { name: "Tour" }))
}
