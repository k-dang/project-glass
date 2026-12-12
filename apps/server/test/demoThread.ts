import {
  GlassRpcs,
  type Image,
  applyTranscriptUpdate,
  emptyTranscript,
  IssueDone,
  jobFailure,
  IssueInProgress,
  IssueNeedsYou,
  type IssueStanding,
  type NewLead,
  RULES_NOTE,
  type NewThread,
  Merge,
  PullRequestRef,
  RPC_PATH,
  localPlace,
  startingPermissionMode,
  TOKEN_PARAM,
  threadLists,
} from "@glass/contracts"
import { Effect, Option, Predicate, Schema, Stream } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { SUBMIT_REVIEW_TOOL } from "../src/agentHost/submitReviewTool"
import { connectRpcClient } from "../src/rpcSocket"
import type { FakePullRequest } from "./fakePullRequest"
import { artifactsThread } from "./demoArtifacts"
import { syntheticReview } from "./demoAgentReview"
import { longThread } from "./demoLongThread"
import {
  changelogThread,
  greetingHeadingThread,
  type MergeAsk,
  onboardingNoteThread,
  README_ISSUE,
} from "./demoReports"
import {
  bash,
  glassTool,
  scriptedThread,
  type ScriptedTurn,
  type ScriptedThread,
  type Tool,
} from "./demoScript"
import {
  DEMO_REPOSITORY,
  SLOW_QUERY_TITLE,
  settledBranch,
  settledPullRequests,
} from "./demoPullRequests"
import { decodeMaterial } from "./fakeAgentRunners"
import { lastUserWords, replyTo, startFakeAnthropic } from "./fakeAnthropic"
import { globalChatReply, isGlobalChat } from "./fakeGlobalChat"
import {
  type FakeModelDelta,
  type FakeModelRequest,
  fakeModelProvider,
  firstUserText,
  askedIndex,
  lastUserText,
  commandFor,
  runCommands,
  textOf,
} from "./fakeModelProvider"
import { seedClone } from "./gitRepositories"
import { fakeAnthropicEnvironment, pinnedClaude } from "./pinnedClaude"
import { installedProgram } from "./replay"

const bundledPiPackage = new URL(
  "../node_modules/@earendil-works/pi-coding-agent/",
  import.meta.url,
)

export const bundledPi = fileURLToPath(new URL("dist/bundle/cli.js", bundledPiPackage))

export const bundledPiProgram = () =>
  installedProgram(fileURLToPath(new URL("package.json", bundledPiPackage)))

const workingSlowly = ({ messages }: FakeModelRequest) => textOf(messages.at(-1)).includes("slowly")

const keepWorkingPrompt = "Keep working until I stop you."

const keepsWorking = (input: FakeModelRequest) => lastUserText(input).startsWith(keepWorkingPrompt)

const busyPrompt = "Stay busy until I stop you."

const staysBusy = (input: FakeModelRequest) => firstUserText(input).startsWith(busyPrompt)

const busyReply = ({ messages }: FakeModelRequest): ReadonlyArray<FakeModelDelta> => [
  { thinking: "Checking the next file." },
  ...`Step ${messages.length}: read the next file, compared it with its tests, and noted what to change before moving on to the one after it.`
    .split(/(?<= )/)
    .map((text) => ({ text })),
  {
    toolCall: { id: `busy-${messages.length}`, ...bash("echo checked") },
  },
]

const reviewsUntilStopped = (input: FakeModelRequest) => {
  const asked = lastUserText(input)

  return (
    asked.startsWith("PR material") &&
    input.messages.at(-1)?.role === "user" &&
    decodeMaterial(asked).title === SLOW_QUERY_TITLE
  )
}

const answersFollowUp = (input: FakeModelRequest) =>
  !isGlobalChat(input) &&
  input.messages.at(-1)?.role === "user" &&
  input.messages.some(({ role }) => role === "assistant")

const slowReply = `Working through it one step at a time. ${Array.from(
  { length: 12 },
  (_, step) => `Step ${step + 1} looks fine.`,
).join(" ")} All done.`

const decodeToolArguments = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject))

const encodeStanding = Schema.encodeSync(IssueNeedsYou)

const isUpdate = (text: string) => text.includes("<glass_update>")

const GLASS_CALL = "demo-glass-"

const nextCall = (
  calls: ReadonlyArray<Tool>,
  results: number,
  { messages }: FakeModelRequest,
  prefix: string,
) => {
  const next = calls[results]

  return next === undefined
    ? undefined
    : [{ toolCall: { id: `${prefix}${messages.length}`, ...next } }]
}

const leadUpdateReply = (
  asks: ReadonlyArray<MergeAsk>,
  input: FakeModelRequest,
): ReadonlyArray<FakeModelDelta> | undefined => {
  const update = lastUserText(input)

  if (!isUpdate(update)) return undefined

  const heard = asks.flatMap((ask) => {
    if (ask.afterReview && update.includes("Review Issue " + ask.issue + " again."))
      return [
        {
          ...ask,
          standing: ask.afterReview(),
          reply:
            "I rechecked the [health check](glass://issue/5). It now returns a JSON object with status set to ok. The updated PR is ready to merge.",
        },
      ]

    return update.includes(ask.heard) ? [ask] : []
  })

  if (heard.length === 0)
    return update.includes("asks a Question")
      ? [{ text: "I need your call on how broadly to search. Answer in Needs you below." }]
      : []

  const calls = heard.map(({ issue, standing }) =>
    glassTool("say_where_issue_stands", { number: issue, standing: encodeStanding(standing) }),
  )

  return (
    nextCall(
      calls,
      input.messages.slice(askedIndex(input)).filter(({ role }) => role === "tool").length,
      input,
      "demo-update-",
    ) ?? [
      {
        text: heard.map(({ reply }) => reply).join("\n\n"),
      },
    ]
  )
}

const callsIn = (text: string) =>
  [...text.matchAll(/^call:(\S+) (.+)$/gm)].map(([, name, json]) =>
    glassTool(name!, decodeToolArguments(json!)),
  )

const glassToolReply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> | undefined => {
  const { messages } = input

  const calling = messages.map((message) =>
    message.role === "user" ? callsIn(textOf(message)) : [],
  )

  const firstCalling = calling.findIndex((calls) => calls.length > 0)

  if (firstCalling === -1) return undefined

  const results = messages.filter(({ tool_call_id }) => tool_call_id?.startsWith(GLASS_CALL)).length

  const called = nextCall(calling.flat(), results, input, GLASS_CALL)

  if (called !== undefined) return called

  if (calling[askedIndex(input)]?.length === 0) return undefined

  return [
    {
      text: messages
        .slice(askedIndex(input) + 1)
        .filter(({ role }) => role === "tool")
        .map((result) => `The fake model saw: ${textOf(result).slice(0, 200)}`)
        .join("\n\n"),
    },
  ]
}

const reviewReply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> | undefined => {
  const asked = lastUserText(input)

  if (!asked.startsWith("PR material")) return undefined

  if (input.messages.at(-1)?.role === "tool") return [{ text: "Handed in the Agent review." }]

  return [
    {
      toolCall: { id: "demo-review", name: SUBMIT_REVIEW_TOOL, arguments: syntheticReview(asked) },
    },
  ]
}

export interface DemoShowcase {
  readonly leads: Array<ScriptedThread>
  readonly seeded: ReadonlyArray<ScriptedThread>
  readonly asks: ReadonlyArray<MergeAsk>
}

export const demoShowcase = (site: string, asks: ReadonlyArray<MergeAsk>): DemoShowcase => ({
  leads: [],
  seeded: [
    longThread,
    artifactsThread,
    onboardingNoteThread,
    greetingHeadingThread(site),
    changelogThread,
  ],
  asks,
})

const writeNote = (name: string, text: string) =>
  glassTool("write_note", { name, text, version: null })

const readmeNotes = scriptedThread({
  name: "demo/lead-takes-notes",
  turns: [
    [
      "Record the README spelling fix in Notes.",
      [
        {
          tools: [
            writeNote(
              "readme-typo-notes.md",
              "The README opening should say Hello. Check the rendered heading when editing it.",
            ),
          ],
        },
        { text: "Saved the heading check in Notes." },
      ],
    ],
  ],
})

const rememberGreeter = "Save the entry point and CI details for the next Thread."

const draftRunningLocally = "Draft docs/running-locally.md from what you can find."

const demoReply = (showcase: DemoShowcase) => {
  const scripts = [readmeNotes, ...showcase.seeded, ...showcase.asks.map(({ thread }) => thread)]

  return (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> => {
    if (isGlobalChat(input)) return globalChatReply(input)

    const review = reviewReply(input)

    if (review !== undefined) return review

    if (staysBusy(input)) return busyReply(input)

    const glassCall = leadUpdateReply(showcase.asks, input) ?? glassToolReply(input)

    if (glassCall !== undefined) return glassCall

    for (const script of [...showcase.leads, ...scripts]) {
      const scripted = script.reply(input)

      if (scripted !== undefined) return scripted
    }

    return unscriptedReply(input)
  }
}

const unscriptedReply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> => {
  const changes = {
    "Write a note": "printf 'hello from the agent\\n' > notes.txt",
    "Write another": "printf 'a second note\\n' > more.txt",
    [draftRunningLocally]:
      "mkdir -p docs && printf '# Running the greeter locally\\n\\n1. Copy .env.example to .env.\\n2. Run npm run dev.\\n' > docs/running-locally.md",
    "Pick up the slow query PR": "git switch -c log-slow-database-queries",
    ...Object.fromEntries(
      settledPullRequests.map((pr) => [pr.title, `git switch -c ${settledBranch(pr)}`]),
    ),
  }

  if (commandFor(changes, input) !== undefined) return runCommands(changes)(input)
  const { messages } = input
  const last = messages.at(-1)

  if (last?.role === "tool")
    return [
      {
        text: "This is a **demo Thread**: the real pi CLI, answered by Glass's fake model provider.\n\nIt ran `ls -la` above, in its own worktree, and found:\n\n```text\nREADME.md\n```",
      },
    ]

  if (workingSlowly(input)) return slowReply.split(/(?<= )/).map((text) => ({ text }))

  if (answersFollowUp(input))
    return [
      { thinking: "Reading your reply." },
      ...`Got it: “${textOf(last)}”.`.split(/(?<= )/).map((text) => ({ text })),
    ]

  return [
    { thinking: "I'll look at what's in the repository first." },
    { toolCall: { id: "demo-ls", name: "bash", arguments: { command: "ls -la" } } },
  ]
}

const failingPrompt = "Upgrade every dependency"

const chunkDelay = (input: FakeModelRequest) => {
  if (staysBusy(input)) return 100

  if (workingSlowly(input) || answersFollowUp(input)) return 300

  if (keepsWorking(input) || reviewsUntilStopped(input)) return 3_600_000

  return 0
}

export const startDemoClaude = Effect.fnUntraced(function* (directory: string) {
  const { url, respond } = yield* startFakeAnthropic
  yield* respond((request) => {
    const words = lastUserWords(request)

    return words.includes(failingPrompt)
      ? {
          type: "error",
          message: "The demo model refused this prompt.",
          afterMs: words.includes("slowly") ? 5_000 : 0,
        }
      : replyTo(request)
  })
  const environment = fakeAnthropicEnvironment(directory, url)
  Object.assign(process.env, environment)

  return pinnedClaude()
})

export const startDemoPi = Effect.fnUntraced(function* (directory: string, showcase: DemoShowcase) {
  yield* fakeModelProvider(directory, {
    reply: demoReply(showcase),
    chunkDelay,
  })
  process.env["PI_CODING_AGENT_DIR"] = join(directory, ".pi", "agent")
})

export const demoCheckout = (repositories: string) => {
  const checkout = join(repositories, DEMO_REPOSITORY.repo)

  if (!existsSync(checkout)) seedClone(repositories, DEMO_REPOSITORY.owner, DEMO_REPOSITORY.repo)

  return checkout
}

export const demoThreadNames = () => {
  const names = new Map<string, string>()

  return {
    branchFor: (request: string) => names.get(request),
    named: <A, E, R>(name: string, message: string, create: Effect.Effect<A, E, R>) =>
      Effect.sync(() => {
        names.set(message, name)
      }).pipe(Effect.andThen(create)),
  }
}

export const seedDemoThreads = Effect.fnUntraced(function* (
  port: number,
  token: string,
  checkout: string,
  reviewed: PullRequestRef,
  named: ReturnType<typeof demoThreadNames>["named"],
  busy: number,
  showcase: DemoShowcase,
) {
  const client = yield* connectRpcClient(
    GlassRpcs,
    `ws://127.0.0.1:${port}${RPC_PATH}?${TOKEN_PARAM}=${token}`,
  )

  const linked = yield* client.LinkLocalCheckout({ path: checkout })

  const thread = (
    name: string,
    harness: NewThread["harness"],
    message: string,
    images: ReadonlyArray<Image> = [],
  ) =>
    named(
      name,
      message,
      client.CreateThread({
        repository: linked.repository,
        baseBranch: "main",
        harness,
        model: null,
        effort: null,
        permissionMode: startingPermissionMode(localPlace, harness, "default"),
        place: localPlace,
        message,
        images,
        skillPacks: [],
        localSkills: false,
      }),
    )

  interface Asked {
    readonly name: string
    readonly message: string
    readonly issue: number
    readonly harness?: NewThread["harness"]
  }

  interface Filed {
    readonly title: string
    readonly description: string
    readonly standing: IssueStanding
  }

  const createThread = ({ message, issue, harness = "pi" }: Asked) =>
    glassTool("create_thread", {
      repository: { owner: linked.repository.owner, repo: linked.repository.repo },
      baseBranch: "main",
      place: localPlace,
      harness,
      model: null,
      effort: null,
      message,
      issue,
    })

  const fileIssue = ({ title, description }: Filed) =>
    glassTool("file_issue", { title, description })

  const sayWhereIssueStands = ({ standing }: Filed, index: number) =>
    Predicate.isTagged(standing, "InProgress")
      ? []
      : [
          glassTool("say_where_issue_stands", {
            number: index + 1,
            standing: Predicate.isTagged(standing, "NeedsYou")
              ? encodeStanding(standing)
              : standing,
          }),
        ]

  const startedBy = Effect.fnUntraced(function* (
    {
      name,
      mark,
      mandate,
      branch,
      rules,
      brief,
      reply,
      followUps = [],
    }: Pick<NewLead, "name" | "mark" | "mandate"> & {
      readonly branch: string
      readonly rules: string
      readonly brief: string
      readonly reply: string
      readonly followUps?: ReadonlyArray<ScriptedTurn>
    },
    filed: ReadonlyArray<Filed>,
    asked: ReadonlyArray<Asked>,
  ) {
    yield* Effect.forEach(asked, (one) => named(one.name, one.message, Effect.void))

    const lead = yield* named(
      branch,
      mandate,
      client.CreateLead({
        repository: linked.repository,
        baseBranch: "main",
        harness: "pi",
        model: null,
        effort: null,
        permissionMode: null,
        place: localPlace,
        skillPacks: [],
        localSkills: false,
        name,
        mark,
        mandate,
      }),
    )

    yield* client.WriteNote({ threadId: lead.id, name: RULES_NOTE, text: rules, version: 1 })

    const tools = [
      ...filed.map(fileIssue),
      ...asked.map(createThread),
      ...filed.flatMap(sayWhereIssueStands),
    ]

    showcase.leads.push(
      scriptedThread({
        name,
        turns: [
          [brief, [...tools.map((tool) => ({ tools: [tool] })), { text: reply }]],
          ...followUps,
        ],
      }),
    )
    yield* client.SendMessage({
      threadId: lead.id,
      message: brief,
      images: [],
      feedback: [],
    })

    yield* client.WatchThreads().pipe(
      threadLists,
      Stream.filter(
        (threads) =>
          threads.filter((started) => started.startedBy === lead.id).length === asked.length,
      ),
      Stream.runHead,
    )

    return lead
  })

  const [merged, ...settled] = settledPullRequests

  // WARNING: The Inbox lists finished Threads by when they finished, so each pi Thread finishes before the next starts for the gallery to see one order.
  const finishedThread = ({
    name,
    opening,
    images = [],
    followUps = [],
  }: {
    readonly name: string
    readonly opening: string
    readonly images?: ReadonlyArray<Image>
    readonly followUps?: ReadonlyArray<string>
  }) =>
    thread(name, "pi", opening, images).pipe(
      Effect.tap(({ id }) =>
        Effect.forEach(
          followUps,
          (message) => client.SendMessage({ threadId: id, message, images: [], feedback: [] }),
          { discard: true },
        ),
      ),
      Effect.flatMap(({ id }) =>
        client.WatchTranscript({ threadId: id }).pipe(
          Stream.scan(() => emptyTranscript, applyTranscriptUpdate),
          Stream.filter(
            ({ queued, turns }) =>
              queued.length === 0 &&
              turns.length === 1 + followUps.length &&
              turns.every((turn) => turn.ended !== null),
          ),
          Stream.runHead,
        ),
      ),
    )

  yield* finishedThread({ name: "demo/look-around", opening: "Show me around this repository." })
  yield* Effect.forEach(
    showcase.seeded,
    (scripted) => finishedThread({ ...scripted, images: scripted.images() }),
    { discard: true },
  )

  const greeter = yield* startedBy(
    {
      name: "Greeter",
      brief:
        "Get the greeting tests unstuck, check the README and health check PRs, and record what we learned from the Node upgrade and code walkthrough.",
      reply:
        "I’ve split this into five Issues. I’ll keep the [tests](glass://issue/1) running while I review the [README](glass://issue/2) and [health check](glass://issue/5) changes.",
      followUps: [
        [
          rememberGreeter,
          [
            {
              tools: [
                writeNote(
                  "greeter.md",
                  "The greeter has one entry point, greet.ts. Check the README against it. CI runs the tests on every push.",
                ),
              ],
            },
            {
              text: "Saved the entry point and CI details in greeter.md. You can find them in Notes.",
            },
          ],
        ],
      ],
      mark: "compass",
      branch: "demo/greeter",
      mandate:
        "The greeter repository: its README, its CI and its dependencies. Releases stay with me.",
      rules:
        "- Keep each PR to one change.\n- Run the tests before you open a PR.\n- Write down what you learn in a Note named after your work.",
    },
    [
      {
        title: "Keep the greeting tests running",
        description:
          "The greeting tests stall on a cold start. Find where and keep them running until they pass.",
        standing: IssueInProgress.make({}),
      },
      {
        title: "Fix the typo in the README",
        description: "The README says Helo. Pick up the open PR that fixes it.",
        standing: IssueInProgress.make({}),
      },
      {
        title: "Move CI to Node 22",
        description: "CI and the engines field still name Node 20.",
        standing: IssueDone.make({}),
      },
      {
        title: "Map the greeter's code",
        description: "Write down where the greeting is built and tested, for the next Threads.",
        standing: IssueDone.make({}),
      },
      {
        title: "Answer the load balancer's health check",
        description:
          "The load balancer pings /health and gets a 404, so it marks the greeter down. Pick up the open PR that adds it.",
        standing: IssueInProgress.make({}),
      },
    ],
    [
      { name: "demo/lead-keeps-working", message: keepWorkingPrompt, issue: 1 },
      {
        name: "demo/lead-asks",
        message: "Ask me which part of the code to look at first.",
        issue: 1,
        harness: "claude-code",
      },
      {
        name: "demo/check-test-command",
        message: "Check how the test suite starts.",
        issue: 1,
        harness: "claude-code",
      },
      ...showcase.asks.map(({ issue, thread: { name, opening } }) => ({
        name,
        message: opening,
        issue,
      })),
      ...(merged === undefined
        ? []
        : [{ name: `demo/${settledBranch(merged)}`, message: merged.title, issue: 3 }]),
      { name: "demo/lead-looks-around", message: "Show me around the greeter.", issue: 4 },
      {
        name: readmeNotes.name,
        message: readmeNotes.opening,
        issue: README_ISSUE,
      },
    ],
  )

  yield* client.WatchThreads().pipe(
    threadLists,
    Stream.map((threads) =>
      threads.find(
        (started) => started.startedBy === greeter.id && started.name === "demo/check-test-command",
      ),
    ),
    Stream.filter(Predicate.isNotUndefined),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.flatMap(({ id }) =>
      client.ChangePermissionMode({ threadId: id, permissionMode: "default" }).pipe(
        Effect.andThen(
          client.SendMessage({
            threadId: id,
            message: "Run `pnpm test` to reproduce the cold start.",
            images: [],
            feedback: [],
          }),
        ),
      ),
    ),
    Effect.forkScoped,
  )

  yield* Effect.forEach(
    showcase.asks,
    ({ issue, movesAfter }) =>
      movesAfter === undefined
        ? Effect.void
        : client.WatchIssues().pipe(
            Stream.filter((issues) =>
              issues.some(
                ({ leadId, number, standing }) =>
                  leadId === greeter.id &&
                  number === issue &&
                  Predicate.isTagged(standing, "NeedsYou") &&
                  standing.merge !== undefined,
              ),
            ),
            Stream.runHead,
            Effect.andThen(Effect.sync(movesAfter)),
            Effect.forkScoped,
          ),
    { discard: true },
  )

  yield* client.SendMessage({
    threadId: greeter.id,
    message: rememberGreeter,
    images: [],
    feedback: [],
  })
  yield* startedBy(
    {
      name: "Docs",
      brief: "Write a local setup guide and check where we should keep future guides.",
      reply:
        "The [setup guide](glass://issue/1) is underway. For [Issue 2](glass://issue/2), should we put future guides in docs/ or guides/? Reply with either folder.",
      followUps: ["docs/", "guides/"].flatMap((folder) =>
        [folder, folder.slice(0, -1), "For Issue 2, I choose " + folder].map(
          (answer): ScriptedTurn => {
            return [
              answer,
              [
                { tools: [writeNote("guides.md", "Keep new guides in " + folder + ".")] },
                {
                  tools: [
                    glassTool("say_where_issue_stands", {
                      number: 2,
                      standing: IssueDone.make({}),
                    }),
                  ],
                },
                { text: "Recorded " + folder + " in Notes and closed [Issue 2](glass://issue/2)." },
              ],
            ]
          },
        ),
      ),
      mark: "leaf",
      branch: "demo/docs",
      mandate: "The docs folder: keep it accurate and short.",
      rules: "- Plain words; no marketing.",
    },
    [
      {
        title: "Write down how to run the greeter locally",
        description:
          "The README stops at npm install. Nobody wrote down the env file, the seed data or the dev server, so each new person asks in chat. Draft docs/running-locally.md and open a PR.",
        standing: IssueInProgress.make({}),
      },
      {
        title: "Decide where the guides live",
        description: "Guides sit in two folders. Pick one before more are written.",
        standing: IssueNeedsYou.make({
          what: "Where should new guides go?",
          choices: ["docs/", "guides/"],
        }),
      },
    ],
    [{ name: "demo/lead-running-locally", message: draftRunningLocally, issue: 1 }],
  )
  yield* Effect.forEach(
    settled,
    (pr) => finishedThread({ name: `demo/${settledBranch(pr)}`, opening: pr.title }),
    { discard: true },
  )
  yield* thread("demo/keeps-working", "pi", keepWorkingPrompt)

  const asking = [
    { name: "demo/claude-permission", message: "Run `pnpm test` and tell me what fails." },
    { name: "demo/claude-question", message: "Ask me which part of the code to look at first." },
  ]

  yield* Effect.forEach(asking, ({ name, message }) => thread(name, "claude-code", message), {
    discard: true,
  })
  yield* thread("demo/claude-fails", "claude-code", `${failingPrompt} to its latest major version.`)

  yield* Effect.forEach(
    Array.from({ length: busy }, (_, index) => index + 1),
    (number) => thread(`scale/busy-${number}`, "pi", `${busyPrompt} (${number} of ${busy})`),
    { discard: true },
  )

  // WARNING: The Inbox orders asks by arrival, so the Global chat asks last for the gallery to see one order.
  yield* client.WatchInbox().pipe(
    Stream.filter((items) =>
      asking.every(({ name }) =>
        items.some(
          (item) =>
            Predicate.isTagged(item, "Thread") &&
            item.thread.name === name &&
            item.reasons.some(Predicate.isTagged("WaitingRequests")),
        ),
      ),
    ),
    Stream.runHead,
  )

  yield* client.SendGlobalMessage({
    message: "Ask me which PR to start with.",
    images: [],
    context: null,
  })

  yield* client.AddToQueue({ references: [reviewed] })
  const queued = yield* client.WatchQueue().pipe(Stream.runHead, Effect.map(Option.getOrThrow))

  const revision = queued.find(
    ({ pullRequest }) => pullRequest.ref.number === reviewed.number,
  )?.revision

  if (!revision) return

  yield* client.StartAgentReview({ pullRequest: reviewed, revision })

  // WARNING: The review's Inbox item lands well after it starts, and the gallery waits for the demo to be done.
  yield* client.WatchAgentReview({ pullRequest: reviewed }).pipe(
    Stream.filter(({ review, job }) => review !== null || jobFailure(job) !== null),
    Stream.runHead,
  )
})

export const mergeDemoPullRequests = Effect.fnUntraced(function* (
  port: number,
  token: string,
  pullRequests: ReadonlyArray<{ readonly title: string; readonly pr: FakePullRequest }>,
) {
  const client = yield* connectRpcClient(
    GlassRpcs,
    `ws://127.0.0.1:${port}${RPC_PATH}?${TOKEN_PARAM}=${token}`,
  )

  yield* Effect.forEach(
    pullRequests,
    ({ pr }) =>
      client.LoadPullRequest({ pullRequest: new PullRequestRef(pr) }).pipe(
        Effect.flatMap(({ pullRequest, revision }) =>
          client.MergePullRequest({
            pullRequestId: pullRequest.id,
            revision,
            action: Merge.make({ method: "merge" }),
          }),
        ),
      ),
    { discard: true },
  )

  const merged = new Set(pullRequests.map(({ title }) => `demo/${settledBranch({ title })}`))

  yield* Stream.zipLatest(
    client.WatchThreads().pipe(threadLists),
    client.WatchSettledThreads(),
  ).pipe(
    Stream.filter(([threads, settled]) => {
      const mergedThreads = threads.filter((thread) => merged.has(thread.name))

      return (
        mergedThreads.length === merged.size &&
        mergedThreads.every((thread) => settled.includes(thread.id))
      )
    }),
    Stream.runHead,
  )
})
