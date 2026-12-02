import {
  GlassRpcs,
  type Image,
  IssueDone,
  IssueInProgress,
  IssueNeedsYou,
  type IssueStanding,
  type NewLead,
  RULES_NOTE,
  type NewThread,
  type PullRequestRef,
  RPC_PATH,
  localPlace,
  TOKEN_PARAM,
} from "@glass/contracts"
import { Effect, Predicate, Schema, Stream } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { SUBMIT_REVIEW_TOOL } from "../src/agentHost/submitReviewTool"
import { GLASS_MCP_PREFIX } from "../src/agentHost/toolCalls"
import { connectRpcClient } from "../src/rpcSocket"
import { artifactsThread } from "./demoArtifacts"
import { syntheticReview } from "./demoAgentReview"
import { longThread } from "./demoLongThread"
import { bash, type ScriptedThread } from "./demoScript"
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

const keepsWorking = (input: FakeModelRequest) => lastUserText(input) === keepWorkingPrompt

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

const glassToolReply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> | undefined => {
  const calls = [...lastUserText(input).matchAll(/^call:(\S+) (.+)$/gm)]

  if (calls.length === 0) return undefined

  const asked = input.messages.findLastIndex(({ role }) => role === "user")
  const results = input.messages.slice(asked + 1).filter(({ role }) => role === "tool")
  const next = calls[results.length]

  if (next === undefined)
    return [
      {
        text: results
          .map((result) => `The fake model saw: ${textOf(result).slice(0, 200)}`)
          .join("\n\n"),
      },
    ]

  return [
    {
      toolCall: {
        id: `demo-glass-${input.messages.length}`,
        name: `${GLASS_MCP_PREFIX}${next[1]}`,
        arguments: decodeToolArguments(next[2]),
      },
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

const scriptedThreads = [longThread, artifactsThread]

const writeNote = (name: string, text: string) =>
  `call:write_note ${JSON.stringify({ name, text, version: null })}`

const readsUpdate = (input: FakeModelRequest) => lastUserText(input).includes("<glass_update>")

const demoReply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> => {
  if (isGlobalChat(input)) return globalChatReply(input)

  const review = reviewReply(input)

  if (review !== undefined) return review

  if (staysBusy(input)) return busyReply(input)

  if (readsUpdate(input)) return [{ text: "Read what Glass told me. Nothing needs you yet." }]

  const glassTool = glassToolReply(input)

  if (glassTool !== undefined) return glassTool

  for (const thread of scriptedThreads) {
    const scripted = thread.reply(input)

    if (scripted !== undefined) return scripted
  }

  const changes = {
    "Write a note": "printf 'hello from the agent\\n' > notes.txt",
    "Write another": "printf 'a second note\\n' > more.txt",
    "Pick up the README typo PR": "git switch -c fix-the-typo-in-the-readme",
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

export const startDemoPi = Effect.fnUntraced(function* (directory: string) {
  yield* fakeModelProvider(directory, {
    reply: demoReply,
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
        permissionMode: harness === "claude-code" ? "default" : null,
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
    `call:create_thread ${JSON.stringify({
      repository: linked.repository,
      baseBranch: "main",
      place: localPlace,
      harness,
      model: null,
      effort: null,
      message,
      issue,
    })}`

  const fileIssue = ({ title, description }: Filed) =>
    `call:file_issue ${JSON.stringify({ title, description })}`

  const sayWhereIssueStands = ({ standing }: Filed, index: number) =>
    Predicate.isTagged(standing, "InProgress")
      ? []
      : [`call:say_where_issue_stands ${JSON.stringify({ number: index + 1, standing })}`]

  const startedBy = Effect.fnUntraced(function* (
    {
      name,
      mark,
      mandate,
      branch,
      rules,
    }: Pick<NewLead, "name" | "mark" | "mandate"> & {
      readonly branch: string
      readonly rules: string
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

    yield* client.SendMessage({
      threadId: lead.id,
      message: [
        ...filed.map(fileIssue),
        ...asked.map(createThread),
        ...filed.flatMap(sayWhereIssueStands),
      ].join("\n"),
      images: [],
      feedback: [],
    })

    yield* client.WatchThreads().pipe(
      Stream.filter(
        (threads) =>
          threads.filter((started) => started.startedBy === lead.id).length === asked.length,
      ),
      Stream.runHead,
    )

    return lead
  })

  const [merged, ...settled] = settledPullRequests

  const scripted = ({ name, images, opening, followUps }: ScriptedThread) =>
    thread(name, "pi", opening, images()).pipe(
      Effect.flatMap(({ id }) =>
        Effect.forEach(
          followUps,
          (message) => client.SendMessage({ threadId: id, message, images: [], feedback: [] }),
          { discard: true },
        ),
      ),
    )

  yield* thread("demo/look-around", "pi", "Show me around this repository.")
  yield* Effect.forEach(scriptedThreads, scripted, { discard: true })
  yield* thread("demo/uncommitted-note", "pi", "Write a note")

  const greeter = yield* startedBy(
    {
      name: "Greeter",
      mark: "compass",
      branch: "demo/greeter",
      mandate:
        "The greeter repository: its README, its CI and its dependencies. Releases stay with me.",
      rules:
        "- Keep each PR to one change.\n- Run the tests before you open a PR.\n- Leave your report in a Note named after your work.",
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
        standing: IssueNeedsYou.make({ what: "review and merge the README fix" }),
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
    ],
    [
      { name: "demo/lead-keeps-working", message: keepWorkingPrompt, issue: 1 },
      {
        name: "demo/lead-asks",
        message: "Ask me which part of the code to look at first.",
        issue: 1,
        harness: "claude-code",
      },
      { name: "demo/lead-readme-typo", message: "Pick up the README typo PR", issue: 2 },
      ...(merged === undefined
        ? []
        : [{ name: `demo/${settledBranch(merged)}`, message: merged.title, issue: 3 }]),
      { name: "demo/lead-looks-around", message: "Show me around the greeter.", issue: 4 },
      {
        name: "demo/lead-reports",
        message: writeNote(
          "readme-typo.md",
          "The README typo is in the second paragraph: 'recieve'. The fix is one word, on its own branch.",
        ),
        issue: 2,
      },
    ],
  )

  yield* client.SendMessage({
    threadId: greeter.id,
    message: writeNote(
      "greeter.md",
      "What I know about the greeter: one entry point, greet.ts, and a README that drifts from it. CI runs the tests on every push.",
    ),
    images: [],
    feedback: [],
  })
  yield* startedBy(
    {
      name: "Docs",
      mark: "leaf",
      branch: "demo/docs",
      mandate: "The docs folder: keep it accurate and short.",
      rules: "- Plain words; no marketing.",
    },
    [
      {
        title: "Write a guide to the release steps",
        description: "Nothing says how a release is cut.",
        standing: IssueInProgress.make({}),
      },
      {
        title: "Decide where the guides live",
        description: "Guides sit in two folders. Pick one before more are written.",
        standing: IssueNeedsYou.make({ what: "choose docs/ or guides/" }),
      },
    ],
    [{ name: "demo/lead-release-guide", message: "Write another", issue: 1 }],
  )
  yield* Effect.forEach(settled, (pr) => thread(`demo/${settledBranch(pr)}`, "pi", pr.title), {
    discard: true,
  })
  yield* thread("demo/keeps-working", "pi", keepWorkingPrompt)
  yield* thread("demo/claude-permission", "claude-code", "Run `pnpm test` and tell me what fails.")
  yield* thread(
    "demo/claude-question",
    "claude-code",
    "Ask me which part of the code to look at first.",
  )
  yield* thread("demo/claude-fails", "claude-code", `${failingPrompt} to its latest major version.`)

  yield* Effect.forEach(
    Array.from({ length: busy }, (_, index) => index + 1),
    (number) => thread(`scale/busy-${number}`, "pi", `${busyPrompt} (${number} of ${busy})`),
    { discard: true },
  )

  yield* client.SendGlobalMessage({
    message: "Ask me which PR to start with.",
    images: [],
    context: null,
  })

  yield* client.AddToQueue({ references: [reviewed] })
  const queued = yield* client.ListSavedQueue()

  const revision = queued.find(
    ({ pullRequest }) => pullRequest.ref.number === reviewed.number,
  )?.revision

  if (revision) yield* client.StartAgentReview({ pullRequest: reviewed, revision })
})
