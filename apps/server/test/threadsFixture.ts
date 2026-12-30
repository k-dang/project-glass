import { randomUUID } from "node:crypto"
import {
  applyTranscriptUpdate,
  type CapturedContext,
  emptyTranscript,
  FollowedRepository,
  type Image,
  isWaiting,
  LeadThread,
  LeadSaidStanding,
  listValues,
  type NewThread,
  MANDATE_NOTE,
  ReportInput,
  type ThreadReport,
  type RequestAnswer,
  type RequestPart,
  type Transcript,
  SandboxPlace,
  type SandboxStatus,
  localPlace,
  Thread,
  type ThreadCheckout,
  type Turn,
  threadLists,
} from "@glass/contracts"
import type { Plugin, SandboxProvider } from "@glass/plugin"
import { Clock, Effect, Layer, Predicate, Schema, Stream } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Git } from "../src/git"
import { Plugins } from "../src/Plugins"
import { ToolCallOrigin } from "../src/mcp/GlassToolRelay"
import { missingLogin, noCapacity, SandboxGone } from "../src/sandboxFailures"
import { placeholderBranch } from "../src/ThreadNames"
import { emptyCheckouts } from "./scriptedCheckouts"
import { type FakeGitHubOptions, startFakeGitHub } from "./fakeGitHub"
import { VIEWER } from "./fakePullRequest"
import { fakeSandboxes, fakeSandboxProvider } from "./fakeSandboxProvider"
import { copiedClone } from "./gitRepositories"
import { isolatedHome, restartableBackend } from "./harness"
import { toolText } from "./mcpClient"
import { syntheticCheckout } from "./syntheticCheckout"
import type { TestServerOptions } from "./testServer"
import { until } from "./until.ts"
import { assert, vi } from "vite-plus/test"

export const repository = new FollowedRepository({ owner: "glass-demo", repo: "greeter" })

export const scriptedHost = fileURLToPath(
  new URL("../dist-test/scriptedAgentHost.mjs", import.meta.url),
)

const cloneRepository = copiedClone(repository.owner, repository.repo)

type LeadAgent = Pick<NewThread, "harness" | "permissionMode">

const piAgent: LeadAgent = { harness: "pi", permissionMode: null }

const syntheticGit = Layer.mock(Git)({
  run: (cwd, given) =>
    Effect.sync(() => {
      const args = given[0] === "-c" ? given.slice(2) : given
      const [command, action] = args

      if (command === "rev-parse" && action === "--show-toplevel") return cwd

      if (command === "config" && action === "--get-regexp")
        return `remote.origin.url https://github.com/${repository.owner}/${repository.repo}.git`

      if (
        command === "fetch" ||
        (command === "worktree" && (action === "remove" || action === "list"))
      )
        return ""

      if (command === "worktree" && action === "add") {
        const [, , tracking, create, branch, folder, ref] = args

        if (
          args.length === 7 &&
          tracking === "--no-track" &&
          create === "-b" &&
          branch &&
          folder &&
          ref
        ) {
          syntheticCheckout(folder, branch)

          return ""
        }
      }

      throw new Error(`Use threadsWithGit for git ${args.join(" ")}`)
    }),
})

const registering = (plugin: Plugin) =>
  Layer.sync(Plugins, () => {
    const sandboxProviders = new Map<string, SandboxProvider>()

    void plugin({
      registerSandboxProvider: (id, provider) => void sandboxProviders.set(id, provider),
      missingLogin,
      noCapacity,
      sandboxGone: () => new SandboxGone(),
    })

    return Plugins.of({ sandboxProviders })
  })

export const threadsFixtureWith = ({
  agentHostBundle = scriptedHost,
  agentRunners,
  git = false,
  clock,
  beforeRequest,
}: {
  readonly agentHostBundle?: string
  readonly agentRunners?: TestServerOptions["agentRunners"]
  readonly git?: boolean
  readonly clock?: Clock.Clock
  readonly beforeRequest?: FakeGitHubOptions["beforeRequest"]
} = {}) =>
  Effect.gen(function* () {
    const github = yield* startFakeGitHub({ beforeRequest })
    const home = yield* isolatedHome
    const repositories = yield* isolatedHome
    const gates = join(home, "gates")
    mkdirSync(gates)
    vi.stubEnv("GLASS_SCRIPTED_GATES", gates)

    const clone = git
      ? cloneRepository(repositories)
      : { checkout: join(repositories, repository.repo), origin: null, main: null }

    if (!git) syntheticCheckout(clone.checkout, "main")

    const sandboxes = fakeSandboxes(home, {
      root: join(repositories, "sandboxes"),
      cloneFrom: clone.origin,
      piCommand: "unused",
      claudeCommand: "unused",
    })

    yield* Effect.addFinalizer(() => Effect.promise(sandboxes.stopHosts))

    const env = {
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      GLASS_AGENT_HOST_BUNDLE: agentHostBundle,
    }

    const { client, baseUrl, mcpCredentials, glassToolRelay, quit, restart } =
      yield* restartableBackend(env, home, {
        agentRunners,
        checkouts: emptyCheckouts,
        git: git ? undefined : syntheticGit,
        plugins: registering(fakeSandboxProvider(sandboxes.settingsPath)),
      }).pipe(
        clock === undefined ? (started) => started : Effect.provideService(Clock.Clock, clock),
      )

    const transcripts = (threadId: string, backend: typeof client) =>
      backend
        .WatchTranscript({ threadId })
        .pipe(Stream.scan(() => emptyTranscript, applyTranscriptUpdate))

    const watch = (
      threadId: string,
      arrived: (transcript: Transcript) => boolean,
      backend = client,
    ) => until(transcripts(threadId, backend), arrived)

    const transcript = (
      threadId: string,
      arrived: (turns: ReadonlyArray<Turn>) => boolean,
      backend = client,
    ) => until(transcripts(threadId, backend).pipe(Stream.map(({ turns }) => turns)), arrived)

    const sandboxStatus = (
      threadId: string,
      arrived: (status: SandboxStatus) => boolean,
      backend = client,
    ) =>
      until(
        backend.WatchThreads().pipe(
          threadLists,
          Stream.map((threads) => threads.find(({ id }) => id === threadId)?.sandbox ?? null),
        ),
        (status): status is SandboxStatus => status !== null && arrived(status),
        arrived.toString(),
      )

    const send = (threadId: string, message: string, images: ReadonlyArray<Image> = []) =>
      client.SendMessage({
        messageId: crypto.randomUUID(),
        threadId,
        message,
        images,
        feedback: [],
      })

    const start = (
      message = "Say hello",
      harness: Pick<NewThread, "harness" | "model" | "effort"> &
        Partial<Pick<NewThread, "permissionMode" | "localSkills">> = {
        harness: "pi",
        model: null,
        effort: null,
      },
      images: ReadonlyArray<Image> = [],
    ) =>
      client.LinkLocalCheckout({ path: clone.checkout }).pipe(
        Effect.andThen(
          client.CreateThread({
            checkout: { repository, baseBranch: "main" },
            message,
            images,
            permissionMode: null,
            place: localPlace,
            localSkills: false,
            ...harness,
          }),
        ),
      )

    const startLead = Effect.fnUntraced(function* (
      mandate?: string,
      agent: Pick<NewThread, "harness" | "permissionMode"> = {
        harness: "pi",
        permissionMode: null,
      },
      checkout: ThreadCheckout | null = { repository, baseBranch: "main" },
    ) {
      yield* client.LinkLocalCheckout({ path: clone.checkout })

      const lead = yield* client.CreateLead({
        checkout,
        model: null,
        effort: null,
        place: localPlace,
        localSkills: false,
        ...agent,
        name: "Greeter",
        lead: { mark: "compass", color: "violet" },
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
        Partial<Pick<NewThread, "localSkills">> = {
        harness: "pi",
        model: null,
        effort: null,
      },
    ) =>
      client.CreateThread({
        checkout: { repository, baseBranch: "main" },
        message,
        images: [],
        permissionMode: null,
        place: SandboxPlace.make({ providerId: "fake" }),
        localSkills: false,
        ...harness,
      })

    const answering = (
      threadId: string,
      arrived: (turns: ReadonlyArray<Turn>) => boolean,
      answer: (part: RequestPart) => RequestAnswer,
    ) => {
      const answered = new Set<string>()

      const answeredTurns = transcripts(threadId, client).pipe(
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
      )

      return until(answeredTurns, arrived)
    }

    return {
      client,
      github,
      baseUrl,
      mcpCredentials,
      pastTheHost: (threadId: string, name: string, args: Schema.JsonObject) =>
        glassToolRelay
          .answer(ToolCallOrigin.ThisDevice(), {
            callId: "past-the-host",
            threadId,
            turnId: null,
            name,
            arguments: args,
          })
          .pipe(
            Effect.map((result) => ({
              status: result.isError ? "failed" : "done",
              text: toolText(result),
            })),
          ),
      threads: until(client.WatchThreads().pipe(threadLists)),
      home,
      clone,
      release: (name: string) => Effect.sync(() => writeFileSync(join(gates, name), "")),
      watch,
      transcript,
      sandboxStatus,
      send,
      answering,
      start,
      startLead,
      startSandbox,
      sandboxes,
      worktree: (threadId: string) =>
        join(
          home,
          ".project-glass",
          "worktrees",
          repository.owner,
          repository.repo,
          placeholderBranch(threadId),
        ),
      quit,
      restart: restart.pipe(Effect.map((restarted) => restarted.client)),
      restartBackend: restart,
    }
  })

export const threadsFixture = threadsFixtureWith()

export const threadsWithGit = threadsFixtureWith({ git: true })

export const settled = (count: number) => (turns: ReadonlyArray<Turn>) =>
  turns.length === count && turns.every((turn) => turn.ended !== null)

export const lastText = (turn: Turn | undefined) =>
  turn?.parts.findLast((part) => Predicate.isTagged(part, "Text"))

export const holding = (turns: ReadonlyArray<Turn>) =>
  turns.some(({ parts }) =>
    parts.some((part) => Predicate.isTagged(part, "Text") && part.text === "Holding."),
  )

type Client = Effect.Success<typeof threadsFixture>["client"]

const globalTranscripts = (client: Client) =>
  client.WatchGlobalTranscript().pipe(Stream.scan(() => emptyTranscript, applyTranscriptUpdate))

export const watchGlobal = (client: Client, arrived: (transcript: Transcript) => boolean) =>
  until(globalTranscripts(client), arrived)

export const globalTurns = (client: Client, arrived: (turns: ReadonlyArray<Turn>) => boolean) =>
  until(globalTranscripts(client).pipe(Stream.map(({ turns }) => turns)), arrived)

export const sendGlobal = (
  client: Client,
  message: string,
  context: CapturedContext | null = null,
) => client.SendGlobalMessage({ messageId: randomUUID(), message, images: [], context })

export const cutOffIn = (turn: Turn | undefined) =>
  Predicate.isTagged(turn?.context, "Update") ? turn.context.cutOff : undefined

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

const standingJson = Schema.encodeSync(Schema.toCodecJson(LeadSaidStanding))

export const sayingWhereThreadStands = (threadId: string, standing: LeadSaidStanding) =>
  glassCall("say_where_thread_stands", { threadId, standing: standingJson(standing) })

export const presentingPlan = (doc: string, answer = "Say bonjour.", ask = "Which greeting?") =>
  glassCall("present_plan", {
    doc,
    plan: {
      answer,
      questions: [
        {
          ask,
          lean: "I'd say bonjour.",
          options: [{ label: "Bonjour", recommended: true }, { label: "Salut" }],
        },
      ],
    },
  })

export const leadThreadsWhere = (
  f: Fixture,
  arrived: (all: ReadonlyArray<LeadThread>) => boolean,
) => until(f.client.WatchLeadThreads().pipe(listValues), arrived)

export const standingWhere = (
  f: Fixture,
  threadId: string,
  arrived: (standing: LeadThread["standing"]) => boolean = () => true,
) =>
  leadThreadsWhere(f, (all) =>
    all.some(({ id, standing }) => id === threadId && arrived(standing)),
  ).pipe(Effect.map((all) => all.find(({ id }) => id === threadId)?.standing))

const reportJson = Schema.encodeSync(Schema.toCodecJson(ReportInput))

export const writingReport = (report: ReportInput) => glassCall("write_report", reportJson(report))

export const reportWhen = (
  f: Fixture,
  threadId: string,
  arrived: (report: ThreadReport | null) => boolean,
) => until(f.client.WatchThreadReport({ threadId }), arrived)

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

export const calledBy = (turn: Turn | undefined) => {
  const [called] = glassCalls(turn) ?? []

  return { status: called?.status, text: decodeResult(called?.output)[0].text }
}

export const decodeCall = <A>(schema: Schema.ConstraintDecoder<A>) => {
  const decode = Schema.decodeUnknownSync(Schema.fromJsonString(schema))

  return ({ status, text }: ReturnType<typeof calledBy>) => {
    assert.equal(status, "done", text)

    return decode(text)
  }
}

const decodeCreated = decodeCall(Schema.Struct({ thread: Thread }))

export const createdBy = (called: ReturnType<typeof calledBy>) => decodeCreated(called).thread

export const createdIn = (turn: Turn | undefined) => createdBy(calledBy(turn))

export type Fixture = Effect.Success<typeof threadsFixture>

export const callsFrom = (f: Fixture, threadId: string) => {
  let made = 0

  return Effect.fnUntraced(function* (call: string) {
    made += 1
    yield* f.send(threadId, call)

    return calledBy(callsIn(yield* f.transcript(threadId, callsSettled(made))).at(-1))
  })
}

export const savingThread = (
  name: string,
  more: { readonly id?: string; readonly waitsFor?: string } = {},
) => glassCall("save_thread", { name, task: `${name}, as the user asked.`, ...more })

const decodeSaved = decodeCall(Schema.Struct({ thread: LeadThread }))

export const savedBy = (called: ReturnType<typeof calledBy>) => decodeSaved(called).thread

export const thisDevice = (message: string) => ({
  repository: { owner: repository.owner, repo: repository.repo },
  baseBranch: "main",
  place: localPlace,
  harness: "pi",
  model: null,
  effort: null,
  message,
})

export const leadWithAThread = Effect.fnUntraced(function* (agent: LeadAgent = piAgent) {
  const f = yield* threadsFixture
  const lead = yield* f.startLead("The greeting.", agent)
  const fromLead = callsFrom(f, lead.id)

  const thread = createdBy(
    yield* fromLead(
      glassCall("create_thread", { ...thisDevice("Say hi"), harness: agent.harness }),
    ),
  )

  yield* f.transcript(lead.id, settled(2))

  return { f, lead, fromLead, thread }
})
