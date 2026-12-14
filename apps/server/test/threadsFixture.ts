import {
  applyTranscriptUpdate,
  type CapturedContext,
  emptyTranscript,
  FollowedRepository,
  type Image,
  isWaiting,
  IssueNeedsYou,
  IssueStanding,
  type NewThread,
  MANDATE_NOTE,
  PullRequestRef,
  ReportInput,
  Revision,
  type ThreadReport,
  type RequestAnswer,
  type RequestPart,
  type Transcript,
  SandboxPlace,
  type SandboxStatus,
  localPlace,
  Thread,
  type Turn,
  threadLists,
} from "@glass/contracts"
import { Clock, Effect, Exit, Option, Predicate, Schema, Scope, Stream } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { startFakeGitHub } from "./fakeGitHub"
import { VIEWER } from "./fakePullRequest"
import { installFakeSandboxProvider } from "./fakeSandboxProvider"
import { seedClone } from "./gitRepositories"
import { isolatedHome, startBackend } from "./harness"
import { scriptedReviews } from "./scriptedReviews"
import { vi } from "vite-plus/test"

export const repository = new FollowedRepository({ owner: "glass-demo", repo: "greeter" })

export const scriptedHost = fileURLToPath(
  new URL("../dist-test/scriptedAgentHost.mjs", import.meta.url),
)

export const threadsFixtureWith = ({
  agentHostBundle = scriptedHost,
  agentRunners,
  git = false,
  clock,
}: {
  readonly agentHostBundle?: string
  readonly agentRunners?: Parameters<typeof startBackend>[2]
  readonly git?: boolean
  readonly clock?: Clock.Clock
} = {}) =>
  Effect.gen(function* () {
    const github = yield* startFakeGitHub({ git })
    const home = yield* isolatedHome
    const repositories = yield* isolatedHome
    const gates = join(home, "gates")
    mkdirSync(gates)
    vi.stubEnv("GLASS_SCRIPTED_GATES", gates)

    const clone = seedClone(repositories, repository.owner, repository.repo)

    const sandboxes = installFakeSandboxProvider(home, {
      root: join(repositories, "sandboxes"),
      cloneFrom: clone.origin,
      piCommand: "unused",
      claudeCommand: "unused",
    })

    yield* Effect.addFinalizer(() => Effect.promise(sandboxes.stopHosts))

    const env = {
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      GLASS_GIT_REMOTE: github.gitUrl,
      GLASS_AGENT_HOST_BUNDLE: agentHostBundle,
    }

    const serverScope = yield* Scope.make()
    yield* Effect.addFinalizer((exit) => Scope.close(serverScope, exit))

    const launchBackend = startBackend(env, home, agentRunners).pipe(
      clock === undefined ? (backend) => backend : Effect.provideService(Clock.Clock, clock),
    )

    const { client, baseUrl, mcpCredentials } = yield* launchBackend.pipe(
      Effect.provideService(Scope.Scope, serverScope),
    )

    const quit = Scope.close(serverScope, Exit.void)

    const launch = launchBackend.pipe(Effect.map((backend) => backend.client))

    const watch = (
      threadId: string,
      until: (transcript: Transcript) => boolean,
      backend = client,
    ) =>
      backend.WatchTranscript({ threadId }).pipe(
        Stream.scan(() => emptyTranscript, applyTranscriptUpdate),
        Stream.filter(until),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      )

    const transcript = (
      threadId: string,
      until: (turns: ReadonlyArray<Turn>) => boolean,
      backend = client,
    ) =>
      watch(threadId, ({ turns }) => until(turns), backend).pipe(Effect.map(({ turns }) => turns))

    const sandboxStatus = (
      threadId: string,
      until: (status: SandboxStatus) => boolean,
      backend = client,
    ) =>
      backend.WatchThreads().pipe(
        threadLists,
        Stream.map((threads) => threads.find(({ id }) => id === threadId)?.sandbox ?? null),
        Stream.filter((status): status is SandboxStatus => status !== null && until(status)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      )

    const send = (threadId: string, message: string, images: ReadonlyArray<Image> = []) =>
      client.SendMessage({ threadId, message, images, feedback: [] })

    const start = (
      message = "Say hello",
      harness: Pick<NewThread, "harness" | "model" | "effort"> &
        Partial<Pick<NewThread, "permissionMode" | "skillPacks" | "localSkills">> = {
        harness: "pi",
        model: null,
        effort: null,
      },
      images: ReadonlyArray<Image> = [],
    ) =>
      client.LinkLocalCheckout({ path: clone.checkout }).pipe(
        Effect.andThen(
          client.CreateThread({
            repository,
            baseBranch: "main",
            message,
            images,
            permissionMode: null,
            place: localPlace,
            skillPacks: [],
            localSkills: false,
            ...harness,
          }),
        ),
      )

    const startLead = Effect.fnUntraced(function* (mandate?: string) {
      yield* client.LinkLocalCheckout({ path: clone.checkout })

      const lead = yield* client.CreateLead({
        repository,
        baseBranch: "main",
        harness: "pi",
        model: null,
        effort: null,
        permissionMode: null,
        place: localPlace,
        skillPacks: [],
        localSkills: false,
        name: "Greeter",
        mark: "compass",
      })

      if (mandate !== undefined)
        yield* client.WriteNote({
          threadId: lead.id,
          name: MANDATE_NOTE,
          text: mandate,
          version: 1,
        })

      return lead
    })

    const startSandbox = (
      message = "Say hello",
      harness: Pick<NewThread, "harness" | "model" | "effort"> &
        Partial<Pick<NewThread, "skillPacks" | "localSkills">> = {
        harness: "pi",
        model: null,
        effort: null,
      },
    ) =>
      client.CreateThread({
        repository,
        baseBranch: "main",
        message,
        images: [],
        permissionMode: null,
        place: SandboxPlace.make({ providerId: "fake" }),
        skillPacks: [],
        localSkills: false,
        ...harness,
      })

    const answering = (
      threadId: string,
      until: (turns: ReadonlyArray<Turn>) => boolean,
      answer: (part: RequestPart) => RequestAnswer,
    ) => {
      const answered = new Set<string>()

      return client.WatchTranscript({ threadId }).pipe(
        Stream.scan(() => emptyTranscript, applyTranscriptUpdate),
        Stream.map(({ turns }) => turns),
        Stream.tap((turns) =>
          Effect.forEach(
            turns.flatMap(({ parts }) => parts.filter(isWaiting)),
            (part) => {
              if (answered.has(part.requestId)) return Effect.void
              answered.add(part.requestId)

              return client.AnswerRequest({
                threadId,
                requestId: part.requestId,
                answer: answer(part),
              })
            },
            { discard: true },
          ),
        ),
        Stream.filter(until),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      )
    }

    return {
      client,
      github,
      baseUrl,
      mcpCredentials,
      threads: client
        .WatchThreads()
        .pipe(threadLists, Stream.runHead, Effect.map(Option.getOrThrow)),
      home,
      clone,
      release: (name: string) => Effect.sync(() => writeFileSync(join(gates, name), "")),
      reviews: scriptedReviews(gates),
      watch,
      transcript,
      sandboxStatus,
      send,
      answering,
      start,
      startLead,
      startSandbox,
      sandboxes,
      worktree: (name: string) =>
        join(home, ".project-glass", "worktrees", repository.owner, repository.repo, name),
      quit,
      launch,
      restart: quit.pipe(Effect.andThen(launch)),
      restartBackend: quit.pipe(Effect.andThen(launchBackend)),
    }
  })

export const threadsFixture = threadsFixtureWith()

export const settled = (count: number) => (turns: ReadonlyArray<Turn>) =>
  turns.length === count && turns.every((turn) => turn.ended !== null)

export const lastText = (turn: Turn | undefined) =>
  turn?.parts.findLast((part) => Predicate.isTagged(part, "Text"))

export const holding = (turns: ReadonlyArray<Turn>) =>
  turns.some(({ parts }) =>
    parts.some((part) => Predicate.isTagged(part, "Text") && part.text === "Holding."),
  )

type Client = Effect.Success<typeof threadsFixture>["client"]

export const watchGlobal = (client: Client, until: (transcript: Transcript) => boolean) =>
  client.WatchGlobalTranscript().pipe(
    Stream.scan(() => emptyTranscript, applyTranscriptUpdate),
    Stream.filter(until),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  )

export const globalTurns = (client: Client, until: (turns: ReadonlyArray<Turn>) => boolean) =>
  watchGlobal(client, ({ turns }) => until(turns)).pipe(Effect.map(({ turns }) => turns))

export const sendGlobal = (
  client: Client,
  message: string,
  context: CapturedContext | null = null,
) => client.SendGlobalMessage({ message, images: [], context })

export const startedWorkTold = (turns: ReadonlyArray<Turn>) =>
  turns.flatMap(({ context }) =>
    Predicate.isTagged(context, "Update")
      ? context.subscriptions.flatMap(({ note, events }) =>
          events.flatMap(({ source, event }) => (source === "glass" ? [{ note, event }] : [])),
        )
      : [],
  )

export const threadEventsTold = (turns: ReadonlyArray<Turn>) =>
  startedWorkTold(turns).flatMap(({ event }) =>
    "threadId" in event ? [[event.threadId, event._tag] as const] : [],
  )

export const lastSettled = (message: string) => (turns: ReadonlyArray<Turn>) =>
  turns.at(-1)?.message === message && turns.every((turn) => turn.ended !== null)

export const glassCall = (name: string, args: Schema.Json) => `call:${name} ${JSON.stringify(args)}`

const standingJson = Schema.encodeSync(Schema.toCodecJson(IssueStanding))

export const sayingWhereIssueStands = (number: number, standing: IssueStanding) =>
  glassCall("say_where_issue_stands", { number, standing: standingJson(standing) })

const reportJson = Schema.encodeSync(Schema.toCodecJson(ReportInput))

export const writingReport = (report: ReportInput) => glassCall("write_report", reportJson(report))

export const reportWhen = (
  f: Fixture,
  threadId: string,
  until: (report: ThreadReport | null) => boolean,
) =>
  f.client
    .WatchThreadReport({ threadId })
    .pipe(Stream.filter(until), Stream.runHead, Effect.map(Option.getOrThrow))

export const askingToMerge = (
  issue: number,
  { owner, repo, number }: Pick<PullRequestRef, "owner" | "repo" | "number">,
  revision: Pick<Revision, "base" | "head">,
) =>
  sayingWhereIssueStands(
    issue,
    IssueNeedsYou.make({
      what: `merge #${number}`,
      merge: {
        pullRequest: new PullRequestRef({ owner, repo, number }),
        revision: new Revision(revision),
      },
    }),
  )

export const callsIn = (turns: ReadonlyArray<Turn>) =>
  turns.filter(({ message }) => message.startsWith("call:"))

export const callsSettled = (count: number) => (turns: ReadonlyArray<Turn>) =>
  callsIn(turns).length === count && turns.every(({ ended }) => ended !== null)

export const glassCalls = (turn: Turn | undefined) =>
  turn?.parts.flatMap((part) =>
    Predicate.isTagged(part, "ToolCall") ? [{ status: part.status, output: part.output }] : [],
  )

const decodeResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Tuple([Schema.Struct({ text: Schema.String })])),
)

const decodeCreated = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ thread: Thread })),
)

export const createdBy = (text: string) => decodeCreated(text).thread

export const calledBy = (turn: Turn | undefined) => {
  const [called] = glassCalls(turn) ?? []

  return { status: called?.status, text: decodeResult(called?.output)[0].text }
}

export const createdIn = (turn: Turn | undefined) => createdBy(calledBy(turn).text)

export type Fixture = Effect.Success<typeof threadsFixture>

export const callsFrom = (f: Fixture, threadId: string) => {
  let made = 0

  return Effect.fnUntraced(function* (call: string) {
    made += 1
    yield* f.send(threadId, call)

    return calledBy(callsIn(yield* f.transcript(threadId, callsSettled(made))).at(-1))
  })
}

export const filing = (title: string) =>
  glassCall("file_issue", { title, description: `${title}, as the user asked.` })

export const thisDevice = (message: string) => ({
  repository: { owner: repository.owner, repo: repository.repo },
  baseBranch: "main",
  place: localPlace,
  harness: "pi",
  model: null,
  effort: null,
  message,
})

export const forIssue = (message: string, issue: number) => ({ ...thisDevice(message), issue })
