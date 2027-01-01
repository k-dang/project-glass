import { randomUUID } from "node:crypto"
import {
  GlassRpcs,
  FollowedRepository,
  type Image,
  applyTranscriptUpdate,
  emptyTranscript,
  jobBusy,
  jobFailure,
  Decision,
  PRESENT_PLAN_TOOL,
  type NewLead,
  MANDATE_NOTE,
  RULES_NOTE,
  type NewThread,
  type Thread,
  Merge,
  PullRequestRef,
  referenceKey,
  RPC_PATH,
  localPlace,
  subjectKey,
  TOKEN_PARAM,
  threadLists,
  listValues,
} from "@glass/contracts"
import { Data, DateTime, Effect, Predicate, Schema, type Scope, Stream, Struct } from "effect"
import { SqlClient } from "effect/sql"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { PI_QUESTION_TOOL } from "../src/agentHost/piQuestionTool"
import { SUBMIT_REVIEW_TOOL } from "../src/agentHost/reviewTools"
import { piTools } from "../src/agentTools"
import { connectRpcClient } from "../src/rpcSocket"
import { askInstructions } from "../src/askPrompt"
import type { ThreadNameAnswer } from "../src/ThreadNames"
import { tourInstructions } from "../src/tourPrompt"
import type { FakePullRequest } from "./fakePullRequest"
import { artifactsThread } from "./demoArtifacts"
import { syntheticReview } from "./demoAgentReview"
import { longThread } from "./demoLongThread"
import type { ReadyPullRequest } from "./demoReadyPullRequests"
import {
  bash,
  glassTool,
  lines,
  scriptedThread,
  slowReply,
  idOf,
  threadLink,
  withThreadIds,
  type ScriptedTurn,
  type ScriptedThread,
  type Tool,
  decodeToolArguments,
} from "./demoScript"
import {
  DEMO_GATEWAY_REPOSITORY,
  DEMO_REPOSITORY,
  demoBranch,
  RATE_LIMIT_TITLE,
  SLOW_QUERY_TITLE,
  settledPullRequests,
} from "./demoPullRequests"
import { decodeMaterial, requestToName, syntheticTour } from "./fakeAgentRunners"
import type { demoControls } from "./demoControls"
import { instructedTask, lastUserWords, replyTo, startFakeAnthropic } from "./fakeAnthropic"
import {
  type CodexAnswer,
  type CodexRequest,
  codexTool,
  fakeCodexEnvironment,
  lastWordsIn,
  startFakeCodexModel,
  toolOutputs,
  wordsIn,
} from "./fakeCodexModel"
import { globalChatReply, isGlobalChat } from "./fakeGlobalChat"
import {
  type FakeModelDelta,
  type FakeModelRequest,
  type FakeModelSettings,
  fakeModelProvider,
  firstUserText,
  askedIndex,
  lastUserText,
  commandFor,
  runCommands,
  textOf,
  toolNames,
} from "./fakeModelProvider"
import { seedClone } from "./gitRepositories"
import { listsUnfinished, needsYouWhen, requestsOf } from "./needsYouWhen"
import { fakeAnthropicEnvironment, pinnedClaude } from "./pinnedClaude"
import { installedProgram } from "./replay"
import { watchSettledIds } from "./standings"
import { asks } from "./asks"
import { until } from "./until"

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

const reviewRequest = (input: FakeModelRequest) => {
  const asked = lastUserText(input)

  if (!asked.startsWith("PR material")) return undefined

  const tools = toolNames(input)

  if (tools.includes(SUBMIT_REVIEW_TOOL)) return { kind: "review", asked } as const

  const readOnly = piTools["read-only"]

  if (tools.length !== readOnly.length || !readOnly.every((name) => tools.includes(name)))
    return undefined

  const { line, files } = decodeMaterial(asked)

  if (line !== undefined) return { kind: "ask", line } as const

  return files === undefined ? undefined : ({ kind: "tour", asked } as const)
}

const answersFollowUp = (input: FakeModelRequest) =>
  !isGlobalChat(input) &&
  input.messages.at(-1)?.role === "user" &&
  input.messages.some(({ role }) => role === "assistant")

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

const decisionJson = Schema.encodeSync(Schema.toCodecJson(Decision))

const failThePr = "Fail the PR"

const warnOnPr = "Warn on the PR"

const reviewDocsMonthly = "Review docs monthly"

const setupGuide = "Draft the local setup guide"

const oneFolder = "Move the old guides into one folder"

const asksAbout = (name: string, decision: Decision) =>
  glassTool("ask_user", { threadId: idOf(name), decision: decisionJson(decision) })

const settles = (name: string) => glassTool("settle_thread", { threadId: idOf(name) })

const docsUpdates = [
  {
    heard: `The Thread "${setupGuide}" finished`,
    calls: [],
    reply: `The ${threadLink("setup guide", setupGuide)} is drafted. It waits for your pick, so it lands in the right folder.`,
  },
  ...[failThePr, warnOnPr, reviewDocsMonthly].map((name) => ({
    heard: `The Thread "${name}" finished`,
    calls: [settles(name)],
    reply: `What you picked is in place, so I settled ${threadLink("its Thread", name)}.`,
  })),
]

const leadUpdateReply = (
  ready: ReadonlyArray<ReadyPullRequest>,
  input: FakeModelRequest,
): ReadonlyArray<FakeModelDelta> | undefined => {
  const update = lastUserText(input)

  if (!isUpdate(update)) return undefined

  const heard = [
    ...ready.map(({ thread, reply }) => ({
      heard: `The Thread "${thread.name}" finished`,
      reply,
      calls: [],
    })),
    {
      heard: `The Thread "${mapGreeterCode.name}" finished`,
      calls: [settles(mapGreeterCode.name)],
      reply: `The ${threadLink("map of the greeter", mapGreeterCode.name)} is done, so I settled its Thread. It saved where the greeting is built and tested in Notes.`,
    },
    ...docsUpdates,
    ...designUpdates,
  ].filter((one) => update.includes(one.heard))

  if (heard.length === 0 && update.includes("asks a Question"))
    return [{ text: "I need your call on how broadly to search. Answer in Needs you below." }]

  return (
    nextCall(
      heard.flatMap(({ calls }) => calls),
      input.messages.slice(askedIndex(input)).filter(({ role }) => role === "tool").length,
      input,
      "demo-update-",
    ) ?? heard.map(({ reply }, index) => ({ text: index === 0 ? reply : `\n\n${reply}` }))
  )
}

const callsIn = (text: string) =>
  [...text.matchAll(/^call:(\S+) (.+)$/gm)].map(([, name, json]) => {
    const args = decodeToolArguments(json!)

    return name === PI_QUESTION_TOOL ? { name, arguments: args } : glassTool(name!, args)
  })

export const glassToolReply = (
  input: FakeModelRequest,
): ReadonlyArray<FakeModelDelta> | undefined => {
  const asked = askedIndex(input)
  const calls = callsIn(textOf(input.messages[asked]))

  if (calls.length === 0) return undefined

  const after = input.messages.slice(asked + 1)

  return (
    nextCall(
      calls,
      after.filter(({ tool_call_id }) => tool_call_id?.startsWith(GLASS_CALL)).length,
      input,
      GLASS_CALL,
    ) ?? [
      {
        text: after
          .filter(({ role }) => role === "tool")
          .map((result) => `The fake model saw: ${textOf(result).slice(0, 200)}`)
          .join("\n\n"),
      },
    ]
  )
}

const checkoutPath = /^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/

type AskedLine = NonNullable<ReturnType<typeof decodeMaterial>["line"]>

const askReply = ({ path, number, side, text }: AskedLine, result: string | undefined) => {
  const expected = text.trim()

  if (side === "base" || !checkoutPath.test(path))
    return { answer: `Demo answer from the diff. This line reads \`${expected}\`.` }

  if (result === undefined) return { read: { path, offset: number, limit: 1 } }

  return {
    answer:
      result.split("\n")[0]?.trim() === expected
        ? `Demo answer. I checked \`${path}\` in the PR checkout. Line ${number} reads \`${expected}\`.`
        : "Demo answer. I couldn't confirm that line in the PR checkout.",
  }
}

const tourReply = (prompt: string, result: string | undefined) => {
  if (decodeMaterial(prompt).title === RATE_LIMIT_TITLE) {
    if (result === undefined) return { read: "src/server/middleware.ts" }

    if (!result.includes("buckets.get(key)"))
      return { error: "Could not find rate limiting in the PR checkout's middleware." }
  }

  return { text: JSON.stringify(syntheticTour(prompt)) }
}

const reviewReply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> | undefined => {
  const request = reviewRequest(input)

  if (request === undefined) return undefined

  if (request.kind === "tour") {
    const last = input.messages.at(-1)
    const reply = tourReply(request.asked, last?.role === "tool" ? textOf(last) : undefined)

    if (reply.read !== undefined)
      return [{ toolCall: { id: "demo-tour", name: "read", arguments: { path: reply.read } } }]

    return [{ text: reply.error ?? reply.text }]
  }

  if (request.kind === "ask") {
    const last = input.messages.at(-1)
    const reply = askReply(request.line, last?.role === "tool" ? textOf(last) : undefined)

    return reply.read
      ? [{ toolCall: { id: "demo-ask", name: "read", arguments: reply.read } }]
      : [{ text: JSON.stringify({ answer: reply.answer }) }]
  }

  if (input.messages.at(-1)?.role === "tool") return [{ text: "Handed in the Agent review." }]

  return [
    {
      toolCall: {
        id: "demo-review",
        name: SUBMIT_REVIEW_TOOL,
        arguments: syntheticReview(request.asked),
      },
    },
  ]
}

const codexTaskReply = (request: CodexRequest): CodexAnswer | undefined => {
  const asked = lastWordsIn(request)

  if (!asked.startsWith("PR material")) return undefined

  const guidance = wordsIn(request, "developer")
  const result = toolOutputs(request).at(-1)

  const read = result?.match(/(?<=^\d+\t).*/gm)?.join("\n") ?? result

  if (guidance.includes(askInstructions)) {
    const { line } = decodeMaterial(asked)

    if (line === undefined) return { text: "Missing diff line." }

    const reply = askReply(line, read)

    return reply.read
      ? codexTool("read_file", reply.read)
      : { text: JSON.stringify({ answer: reply.answer }) }
  }

  if (guidance.includes(tourInstructions)) {
    const reply = tourReply(asked, read)

    return reply.read === undefined
      ? { text: reply.error ?? reply.text }
      : codexTool("read_file", { path: reply.read, offset: null, limit: null })
  }

  return result === undefined
    ? codexTool(SUBMIT_REVIEW_TOOL, syntheticReview(asked))
    : { text: "Handed in the Agent review." }
}

export interface DemoShowcase {
  readonly pendingReplies: Map<string, () => Promise<void>>
  readonly leads: Array<ScriptedThread>
  readonly seeded: ReadonlyArray<ScriptedThread>
  readonly ready: ReadonlyArray<ReadyPullRequest>
}

export const demoShowcase = (ready: ReadonlyArray<ReadyPullRequest>): DemoShowcase => ({
  pendingReplies: new Map(),
  leads: [],
  seeded: [longThread, artifactsThread],
  ready,
})

const writeNote = (name: string, text: string) =>
  glassTool("write_note", { name, text, version: null })

const mapGreeterCode = scriptedThread({
  name: "Map the greeter code",
  turns: [
    [
      "Write down where the greeting is built and tested in a Note.",
      [
        {
          tools: [
            writeNote(
              "greeter-code.md",
              "The greeting is built in greet.ts. Run its tests with npm test.",
            ),
          ],
        },
        { text: "Saved where the greeting is built and tested in Notes." },
      ],
    ],
  ],
})

const greeterBrief =
  "Get the greeting tests unstuck, check the README and health check PRs, and record what we learned from the Node upgrade and code walkthrough."

const docsBrief =
  "Write a local setup guide, check where we should keep future guides, and plan how to stop the docs going stale."

const weatherBrief =
  "Name the storm alert, retry failed webhooks, redesign the forecast card, and plan a storm page."

const whereGuidesGo = "Where should new guides go?"

const whenDocBreaks = "What happens when a command in the docs breaks?"

const docsPlan: Decision = {
  answer: "Run the commands in the docs on every PR, and fail the PR when one breaks.",
  figures: [
    {
      mermaid: lines(
        "flowchart LR",
        "  A[PR opens] --> B[CI runs the docs' commands]",
        "  B -->|all pass| C[Ready to merge]",
        "  B -->|one breaks| D[PR fails, naming the doc]",
      ),
      caption: "What happens when a PR breaks a doc",
    },
  ],
  questions: [
    {
      ask: whenDocBreaks,
      lean: "I'd fail the PR, because a warning is easy to skip.",
      options: [
        {
          label: warnOnPr,
          tradeoffs: [
            { quality: "Catches breaks early", level: "Medium", because: "if someone reads it" },
            {
              quality: "Stays out of your way",
              level: "Medium",
              because: "one more comment to read",
            },
          ],
        },
        {
          label: reviewDocsMonthly,
          current: true,
          tradeoffs: [
            { quality: "Catches breaks early", level: "Low", because: "can take weeks" },
            { quality: "Stays out of your way", level: "High", because: "nothing runs on PRs" },
          ],
        },
        {
          label: failThePr,
          recommended: true,
          tradeoffs: [
            { quality: "Catches breaks early", level: "High", because: "before it merges" },
            {
              quality: "Stays out of your way",
              level: "Low",
              because: "a broken doc stops your merge",
            },
          ],
        },
      ],
    },
    {
      ask: "Which docs should it check?",
      lean: "I'd start with setup, where the breaks have been.",
      skippable: true,
      options: [{ label: "Setup only", recommended: true }, { label: "All of docs/" }],
    },
    {
      ask: "What about commands that need a login?",
      lean: "I'd skip them and list them in the PR.",
      skippable: true,
      options: [{ label: "Skip and list", recommended: true }, { label: "Use a test login" }],
    },
  ],
  ownChoices: [
    "It runs only the shell commands, so other examples stay unchecked.",
    "The same PR fixes the commands that already fail.",
  ],
}

const revisedDocsPlan: Decision = {
  ...docsPlan,
  answer: "Run the commands in the docs on every PR, but only warn when one breaks.",
  figures: [
    {
      mermaid: lines(
        "flowchart LR",
        "  A[PR opens] --> B[CI runs the docs' commands]",
        "  B -->|all pass| C[Ready to merge]",
        "  B -->|one breaks| D[Comment names the doc]",
        "  D --> C",
      ),
      caption: "A broken doc no longer blocks the PR",
    },
  ],
  questions: docsPlan.questions.map((question) =>
    question.ask === whenDocBreaks
      ? {
          ...question,
          lean: "I'd warn, since you don't want a doc to hold up a merge.",
          options: (question.options ?? []).map((option) => ({
            ...Struct.omit(option, ["recommended"]),
            ...(option.label === warnOnPr && { recommended: true as const }),
          })),
        }
      : question,
  ),
}

const nameAlert = "Name the storm alert"

const planRetries = "Plan webhook retries"

const redesignCard = "Redesign the forecast card"

const designUpdates = [nameAlert, planRetries, redesignCard].map((name) => ({
  heard: `The Thread "${name}" finished`,
  calls: [],
  reply: `${threadLink(name, name)} waits for your answer in Needs you.`,
}))

const forecastCards = [
  "<!doctype html><html><head><style>",
  "body{font-family:var(--font-ui);color:var(--foreground);font-size:13px}",
  ".both{display:flex;flex-wrap:wrap;gap:24px}section{flex:1 1 280px}h2{font-size:13px;margin:0 0 8px}",
  ".card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:16px}",
  ".row{display:flex;align-items:center;gap:12px;padding:6px 0}.day{width:36px;color:var(--muted-foreground)}",
  ".bar{height:8px;border-radius:4px;background:var(--chart-1)}.days{display:flex;gap:16px;align-items:flex-end;height:190px}",
  ".column{flex:1;text-align:center;color:var(--muted-foreground)}.column i{display:block;background:var(--chart-2);border-radius:4px;margin:6px 0}",
  "</style></head><body><div class='both'><section><h2>List</h2><div class='card'>",
  ...[
    ["Mon", 60, 18],
    ["Tue", 75, 21],
    ["Wed", 45, 15],
    ["Thu", 85, 24],
    ["Fri", 70, 20],
  ].map(
    ([day, width, degrees]) =>
      `<div class='row'><span class='day'>${day}</span><span class='bar' style='width:${width}%'></span><span>${degrees}°</span></div>`,
  ),
  "</div></section><section><h2>Columns</h2><div class='card days'>",
  ...[
    ["Mon", 90, 18],
    ["Tue", 110, 21],
    ["Wed", 70, 15],
    ["Thu", 130, 24],
    ["Fri", 105, 20],
  ].map(
    ([day, height, degrees]) =>
      `<div class='column'>${degrees}°<i style='height:${height}px'></i>${day}</div>`,
  ),
  "</div></section></div></body></html>",
].join("")

const retryDecision: Decision = {
  answer: "Retry failed webhooks from a saved queue, and give up after a day.",
  questions: [
    {
      ask: "How should a failed webhook retry?",
      lean: "I'd use a queue, because the service restarts on every deploy.",
      options: [
        {
          label: "Retry in the request",
          current: true,
          tradeoffs: [
            { quality: "Survives a restart", level: "Low", because: "a restart loses retries" },
            { quality: "Small change", level: "High", because: "it works this way today" },
            { quality: "Fast responses", level: "Low", because: "callers wait for each retry" },
          ],
        },
        {
          label: "Retry from a saved queue",
          recommended: true,
          tradeoffs: [
            {
              quality: "Survives a restart",
              level: "High",
              because: "retries are in the database",
            },
            { quality: "Small change", level: "Medium", because: "one table and one worker" },
            { quality: "Fast responses", level: "High", because: "the worker does the waiting" },
          ],
        },
        {
          label: "Use a hosted queue",
          tradeoffs: [
            { quality: "Survives a restart", level: "High", because: "the provider keeps them" },
            { quality: "Small change", level: "Low", because: "a new service to run and pay for" },
            { quality: "Fast responses", level: "High", because: "nothing waits in the request" },
          ],
        },
      ],
    },
    {
      ask: "What happens to a webhook that still fails after a day?",
      lean: "I'd keep it in a list, so you can send it again once the other side is back.",
      options: [
        {
          label: "Keep it in a failed list",
          why: "You see it in the admin page and can send it again.",
          recommended: true,
        },
        { label: "Drop it", why: "It is logged and gone; the sender has to start over." },
      ],
    },
    {
      ask: "How long between retries?",
      lean: "I'd back off, so a service that is down isn't flooded when it returns.",
      skippable: true,
      options: [{ label: "Double the wait", recommended: true }, { label: "Every five minutes" }],
    },
  ],
  ownChoices: [
    "Retries keep the order the webhooks arrived in.",
    "A webhook the other side refuses with a 400 isn't retried.",
  ],
}

const cardDecision = (visualization: string): Decision => ({
  answer: "Show the five days as a list, which still fits on a phone.",
  figures: [{ visualization, caption: "The same five days as a list and as columns" }],
  questions: [
    {
      ask: "Which layout should the forecast card use?",
      lean: "I'd take the list, because the temperatures line up and it narrows well.",
      options: [
        { label: "List", why: "One row a day, read top to bottom.", recommended: true },
        { label: "Columns", why: "One column a day, closer to a chart.", current: true },
      ],
    },
    {
      ask: "Should rain show on the card?",
      lean: "I'd leave it for the detail page.",
      skippable: true,
      options: [{ label: "Leave it out", recommended: true }, { label: "Add a rain line" }],
    },
  ],
})

const alertDecision: Decision = {
  questions: [{ ask: "How urgent should the storm alert sound?" }],
  figures: [
    {
      mermaid: lines(
        "flowchart LR",
        "  A[Storm forecast] --> B{Within 6 hours?}",
        "  B -->|yes| C[Alert now]",
        "  B -->|no| D[Morning summary]",
      ),
      caption: "When the alert goes out",
    },
  ],
}

const shownVisualizationId = (results: ReadonlyArray<string>) =>
  results.flatMap((text) => /"visualization":\s*\{\s*"id":\s*"([^"]+)"/.exec(text)?.[1] ?? [])[0] ??
  ""

const STORM_PLAN = "storm-page-plan"

const stormPage = [
  "<!doctype html><html><head><style>",
  "body{font-family:var(--font-ui);color:var(--foreground);font-size:14px}h2{font-size:15px;margin:24px 0 8px}",
  ".box{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:16px}",
  ".map{height:360px;background:radial-gradient(circle at 60% 45%,var(--chart-1),var(--card) 55%)}",
  ".hour{display:flex;gap:16px;align-items:center;padding:10px 0;border-bottom:1px solid var(--border)}",
  ".hour b{width:56px}.hour i{height:10px;border-radius:5px;background:var(--chart-2)}",
  "</style></head><body><h2>Where the storm is</h2><div class='box map'></div><h2>Hour by hour</h2><div class='box'>",
  ...Array.from(
    { length: 12 },
    (_, hour) =>
      `<div class='hour'><b>${hour + 8}:00</b><i style='width:${20 + hour * 5}%'></i>${hour + 2} mm</div>`,
  ),
  "</div><h2>What to do</h2><div class='box'>Bring in anything loose, and stay off the coast road.</div>",
  "</body></html>",
].join("")

const stormPlan = (visualization: string): Decision => ({
  answer: "Give a storm one page: the map first, then each hour, then what to do.",
  figures: [{ visualization, caption: "The storm page, top to bottom" }],
  questions: [
    {
      ask: "What should the page open on?",
      lean: "I'd open on the map, because where it is matters before when.",
      options: [
        { label: "The map", why: "You see at once if it heads for you.", recommended: true },
        { label: "The hours", why: "You see at once how long you have." },
      ],
    },
    {
      ask: "How often should it refresh?",
      lean: "I'd refresh every five minutes, as often as the forecast changes.",
      skippable: true,
      options: [{ label: "Every five minutes", recommended: true }, { label: "Every minute" }],
    },
  ],
})

const stormPlanner = scriptedThread({
  name: "Plan the storm page",
  turns: [
    [
      "Plan a page for a storm, with a mockup. Change no code.",
      [
        {
          tools: [
            glassTool("save_glass_doc", {
              name: STORM_PLAN,
              text: "Give a storm one page: the map first, then each hour, then what to do.",
            }),
          ],
        },
        { tools: [glassTool("show_visualization", { title: "Storm page", html: stormPage })] },
        {
          tools: (results) => [
            glassTool(PRESENT_PLAN_TOOL, {
              doc: STORM_PLAN,
              plan: decisionJson(stormPlan(shownVisualizationId(results))),
            }),
          ],
        },
        { text: "The plan is ready, with a mockup of the whole page." },
      ],
    ],
  ],
})

const planDocs = "Plan how to keep the docs from going stale. Change no code."

const DOCS_PLAN = "docs-freshness-plan"

const presentsDocsPlan = (plan: Decision, replace: boolean, text: string): ScriptedTurn[1] => [
  {
    tools: [
      glassTool("save_glass_doc", {
        name: DOCS_PLAN,
        text: lines(
          plan.answer ?? "",
          "",
          "1. Add a script that runs each `sh` block in `docs/`.",
          "2. Call it from the CI workflow.",
          "3. Fix the commands that already fail.",
        ),
        ...(replace && { replace }),
      }),
    ],
  },
  { tools: [glassTool(PRESENT_PLAN_TOOL, { doc: DOCS_PLAN, plan })] },
  { text },
]

const docsPlanner = scriptedThread({
  name: "Plan how to keep the docs fresh",
  turns: [
    [
      planDocs,
      presentsDocsPlan(
        docsPlan,
        false,
        "The plan is ready. Ask me anything about it, or tell me what to change.",
      ),
    ],
  ],
  startingWith: [
    [
      "",
      presentsDocsPlan(
        revisedDocsPlan,
        true,
        "I changed the plan so a broken doc warns instead of blocking the PR.",
      ),
    ],
  ],
})

const planners = [docsPlanner.name, stormPlanner.name]

const rememberGreeter = "Save the entry point and CI details for the next Thread."

const draftRunningLocally = "Draft docs/running-locally.md from what you can find."

const scriptedReply = (showcase: DemoShowcase) => {
  const reply = scriptedDeltas(showcase)

  return (input: FakeModelRequest) => {
    const deltas = reply(input)

    return deltas && withThreadIds(deltas, input)
  }
}

const scriptedDeltas = (showcase: DemoShowcase) => {
  const scripts = [
    mapGreeterCode,
    docsPlanner,
    stormPlanner,
    ...showcase.seeded,
    ...showcase.ready.map(({ thread }) => thread),
  ]

  return (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> | undefined => {
    if (isGlobalChat(input)) return globalChatReply(input)

    const review = reviewReply(input)

    if (review !== undefined) return review

    if (staysBusy(input)) return busyReply(input)

    const glassCall = leadUpdateReply(showcase.ready, input) ?? glassToolReply(input)

    if (glassCall !== undefined) return glassCall

    for (const script of [...showcase.leads, ...scripts]) {
      const scripted = script.reply(input)

      if (scripted !== undefined) return scripted
    }

    return undefined
  }
}

const unscriptedReply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> => {
  const changes = {
    "Write a note": "printf 'hello from the agent\\n' > notes.txt",
    "Write another": "printf 'a second note\\n' > more.txt",
    [draftRunningLocally]:
      "mkdir -p docs && printf '# Running the greeter locally\\n\\n1. Copy .env.example to .env.\\n2. Run npm run dev.\\n' > docs/running-locally.md",
    "Pick up the slow query PR": "git switch -c log-slow-database-queries",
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

const chunkDelay =
  (scripted: ReturnType<typeof scriptedReply>) =>
  (input: FakeModelRequest): number => {
    if (staysBusy(input)) return 100

    if (keepsWorking(input)) return 3_600_000

    const request = reviewRequest(input)

    if (
      request?.kind === "review" &&
      input.messages.at(-1)?.role === "user" &&
      decodeMaterial(request.asked).title === SLOW_QUERY_TITLE
    )
      return 3_600_000

    if (scripted(input) !== undefined) return 0

    return workingSlowly(input) || answersFollowUp(input) ? 40 : 0
  }

const isStructuredOutput = Schema.is(Schema.Struct({ name: Schema.Literal("StructuredOutput") }))

const startDemoClaude = Effect.fnUntraced(function* (
  directory: string,
  showcase: DemoShowcase,
  waitForReplies: ReturnType<typeof demoControls>["waitForReplies"],
  nameFor?: (prompt: string) => ThreadNameAnswer | undefined,
) {
  const { url, respond } = yield* startFakeAnthropic(waitForReplies)
  yield* respond(async (request) => {
    const ask = instructedTask(request, askInstructions)

    if (ask !== undefined) {
      const { line } = decodeMaterial(ask.prompt)

      if (!line) return { type: "error", message: "Missing diff line." }

      const prefix = `${line.number}\t`

      const reply = askReply(
        line,
        ask.result?.startsWith(prefix) ? ask.result.slice(prefix.length) : ask.result,
      )

      if (reply.read) {
        const { path, offset, limit } = reply.read

        return { type: "tool_use", name: "Read", input: { file_path: path, offset, limit } }
      }

      const input = { answer: reply.answer }

      return request.tools?.some(isStructuredOutput)
        ? { type: "tool_use", name: "StructuredOutput", input }
        : { type: "text", text: JSON.stringify(input) }
    }

    const tour = instructedTask(request, tourInstructions)

    if (tour !== undefined) {
      const reply = tourReply(tour.prompt, tour.result)

      if (reply.read !== undefined)
        return { type: "tool_use", name: "Read", input: { file_path: reply.read } }

      if (reply.error !== undefined) return { type: "error", message: reply.error }

      return { type: "text", text: reply.text }
    }

    const words = lastUserWords(request)

    const prompt = requestToName(words)

    if (prompt !== undefined && request.tools?.some(isStructuredOutput)) {
      const title = prompt.split(/\s+/).slice(0, 4).join(" ")
      const input = nameFor?.(prompt) ?? { title, branch: `feat/${title}` }

      return { type: "tool_use", name: "StructuredOutput", input }
    }

    await showcase.pendingReplies.get(words)?.()

    return words.includes(failingPrompt)
      ? {
          type: "error",
          message: "The demo model refused this prompt.",
          afterMs: words.includes("slowly") ? 5_000 : 0,
        }
      : replyTo(request)
  })

  return fakeAnthropicEnvironment(directory, url)
})

export const startDemoProviders = Effect.fnUntraced(function* (
  demo: string,
  showcase: DemoShowcase,
  waitForReplies: ReturnType<typeof demoControls>["waitForReplies"],
  nameFor?: (prompt: string) => ThreadNameAnswer | undefined,
) {
  const claude = yield* startDemoClaude(join(demo, "claude"), showcase, waitForReplies, nameFor)
  const codexUrl = yield* startFakeCodexModel(waitForReplies, codexTaskReply)
  const directory = join(demo, "pi")
  const scripted = scriptedReply(showcase)

  const settings: FakeModelSettings = {
    beforeReply: waitForReplies,
    reply: (input) => scripted(input) ?? unscriptedReply(input),
    chunkDelay: chunkDelay(scripted),
  }

  const pi = yield* fakeModelProvider(directory, settings, { enabledModels: ["glass-test/*"] })

  return {
    holdGlobalChat: Effect.acquireRelease(pi.release({ ...settings, hang: isGlobalChat }), () =>
      pi.release(settings),
    ),
    commands: { "claude-code": pinnedClaude(), pi: bundledPi, codex: "codex" },
    environment: {
      ...claude,
      ...fakeCodexEnvironment(join(demo, "codex"), codexUrl),
      PI_CODING_AGENT_DIR: join(directory, ".pi", "agent"),
    },
  }
})

export const demoCheckout = (repositories: string) => {
  const checkout = join(repositories, DEMO_REPOSITORY.repo)

  if (!existsSync(checkout)) seedClone(repositories, DEMO_REPOSITORY.owner, DEMO_REPOSITORY.repo)

  return checkout
}

export const demoThreadNames = () => {
  const names = new Map<string, string>()

  const pending = new Set<string>()

  return {
    nameFor: (request: string): ThreadNameAnswer | undefined => {
      const title = names.get(request)

      return title !== undefined && pending.delete(request)
        ? { title, branch: demoBranch(title) }
        : undefined
    },
    chosen: (name: string) => [...names.values()].includes(name),
    named: <A, E, R>(name: string, message: string, create: Effect.Effect<A, E, R>) =>
      Effect.sync(() => {
        if (names.has(message))
          throw new Error(`${name} and ${names.get(message)} open with the same message`)

        names.set(message, name)
        pending.add(message)
      }).pipe(Effect.andThen(create)),
  }
}

export const demoRepository = new FollowedRepository(DEMO_REPOSITORY)

const demoClient = (port: number, token: string) =>
  connectRpcClient(GlassRpcs, `ws://127.0.0.1:${port}${RPC_PATH}?${TOKEN_PARAM}=${token}`)

const connectDemo = Effect.fnUntraced(function* (
  port: number,
  token: string,
  named: ReturnType<typeof demoThreadNames>["named"],
) {
  const client = yield* demoClient(port, token)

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
        checkout: { repository: demoRepository, baseBranch: "main" },
        harness,
        model: null,
        effort: null,
        permissionMode: harness === "pi" ? null : "default",
        place: localPlace,
        message,
        images,
        localSkills: false,
      }),
    )

  return { client, thread }
})

const [merged, ...settledHistory] = settledPullRequests

const untilTurnsEnd = Effect.fnUntraced(function* (
  client: Effect.Success<ReturnType<typeof connectDemo>>["client"],
  { id, name }: { readonly id: string; readonly name: string },
  atLeast = 1,
) {
  const transcript = client
    .WatchTranscript({ threadId: id })
    .pipe(Stream.scan(() => emptyTranscript, applyTranscriptUpdate))

  for (let count = 1; count < atLeast; count++)
    yield* until(
      transcript,
      ({ earlierTurns, turns }) =>
        earlierTurns + turns.filter(({ ended }) => ended !== null).length >= count,
      `${name} to end Turn ${count}`,
    )

  return yield* until(
    transcript,
    ({ earlierTurns, queued, turns }) =>
      queued.length === 0 &&
      earlierTurns + turns.length >= atLeast &&
      turns.every((turn) => turn.ended !== null),
    `${name} to end Turn ${atLeast} and every queued one`,
  )
})

const untilLeadHears = (
  client: Effect.Success<ReturnType<typeof connectDemo>>["client"],
  { id, name }: { readonly id: string; readonly name: string },
  started: ReadonlyArray<string>,
) =>
  until(
    client
      .WatchTranscript({ threadId: id })
      .pipe(Stream.scan(() => emptyTranscript, applyTranscriptUpdate)),
    ({ queued, turns }) => {
      const heard = new Set(
        turns.flatMap(({ context }) =>
          Predicate.isTagged(context, "Update")
            ? context.subscriptions.map(({ subject }) => subjectKey(subject))
            : [],
        ),
      )

      return (
        queued.length === 0 &&
        turns.every(({ ended }) => ended !== null) &&
        started.every((threadId) => heard.has(threadId))
      )
    },
    `${name} to hear from every Thread it started`,
  )

export const demoHistory = (showcase: DemoShowcase) => [
  {
    name: "Look around the repository",
    opening: "Show me around this repository.",
    images: [],
    followUps: [],
  },
  ...showcase.seeded.map(({ name, opening, images, followUps }) => ({
    name,
    opening,
    images: images(),
    followUps,
  })),
  ...settledHistory.map((pr) => ({
    name: pr.title,
    opening: pr.title,
    images: [],
    followUps: [],
  })),
]

export const linkDemoCheckout = Effect.fnUntraced(function* (
  port: number,
  token: string,
  checkout: string,
) {
  const client = yield* demoClient(port, token)

  yield* client.LinkLocalCheckout({ path: checkout })
})

export const seedDemoHistory = Effect.fnUntraced(function* (
  port: number,
  token: string,
  named: ReturnType<typeof demoThreadNames>["named"],
  history: ReturnType<typeof demoHistory>,
) {
  const { client, thread } = yield* connectDemo(port, token, named)

  const started = yield* Effect.forEach(history, ({ name, opening, images, followUps }) =>
    thread(name, "pi", opening, images).pipe(
      Effect.tap(({ id }) =>
        Effect.forEach(
          followUps,
          (message) =>
            client.SendMessage({
              messageId: crypto.randomUUID(),
              threadId: id,
              message,
              images: [],
              feedback: [],
            }),
          { discard: true },
        ),
      ),
      Effect.map(({ id, createdAt }) => ({ id, name, createdAt, turns: 1 + followUps.length })),
    ),
  )

  yield* Effect.forEach(started, (one) => untilTurnsEnd(client, one, one.turns), {
    concurrency: "unbounded",
    discard: true,
  })

  yield* until(
    client.WatchThreads().pipe(threadLists),
    (threads) =>
      started.every(({ id, name }) =>
        threads.some((listed) => listed.id === id && listed.name === name),
      ),
    "every history Thread to get its name",
  )

  return started
})

const HISTORY_SPACING_MINUTES = 90

const shifted = (sql: SqlClient.SqlClient, column: string, by: string) =>
  sql`strftime('%Y-%m-%dT%H:%M:%fZ', ${sql(column)}, ${by})`

export const backdateDemoHistory = Effect.fnUntraced(function* (
  history: ReadonlyArray<Pick<Thread, "id" | "createdAt">>,
) {
  const sql = yield* SqlClient.SqlClient
  const now = yield* DateTime.now

  yield* sql.withTransaction(
    Effect.forEach(
      history,
      Effect.fnUntraced(function* ({ id, createdAt }, index) {
        const startedAt = DateTime.subtract(now, {
          minutes: (history.length - index) * HISTORY_SPACING_MINUTES,
        })

        const by = `${(DateTime.toEpochMillis(startedAt) - DateTime.toEpochMillis(createdAt)) / 1000} seconds`

        yield* sql`
          UPDATE thread SET
            created_at = ${shifted(sql, "created_at", by)},
            turn_seen_at = ${shifted(sql, "turn_seen_at", by)},
            kept_going_at = ${shifted(sql, "kept_going_at", by)},
            settled_at = ${shifted(sql, "settled_at", by)}
          WHERE id = ${id}
        `
        yield* sql`
          UPDATE thread_turn SET
            sent_at = ${shifted(sql, "sent_at", by)},
            ended = json_set(
              ended, '$.at', strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(ended, '$.at'), ${by})
            )
          WHERE thread_id = ${id} AND ended IS NOT NULL
        `
      }),
      { concurrency: 1, discard: true },
    ),
  )
})

interface Asked {
  readonly name: string
  readonly message: string
  readonly harness?: NewThread["harness"]
}

const createThread = ({ name, message, harness = "pi" }: Asked) =>
  glassTool("create_thread", {
    repository: DEMO_REPOSITORY,
    baseBranch: "main",
    place: localPlace,
    harness,
    model: null,
    effort: null,
    name,
    message,
  })

const leadKeepsWorking: Asked = {
  name: "Locate the greeting tests",
  message: "Locate the greeting tests.",
}

const leadAsks: Asked = {
  name: "Check README test coverage",
  message: "Check which greeting tests cover the README.",
  harness: "claude-code",
}

const checkCommand: Asked = {
  name: "Check how the tests start",
  message: "Check how the test suite starts.",
  harness: "claude-code",
}

const standalone = [
  ["Inspect the repository layout", "pi", "Inspect the repository layout."],
  ["Check for outdated dependencies", "claude-code", "Check which dependencies are out of date."],
] as const

export const seedDemoReview = Effect.fnUntraced(function* (
  port: number,
  token: string,
  reviewed: PullRequestRef,
) {
  const client = yield* demoClient(port, token)

  yield* client.AddToQueue({ references: [reviewed] })
  const queued = yield* until(client.WatchQueue(), undefined, "the Queue")

  const key = referenceKey(reviewed)

  const revision = queued.find(({ pullRequest }) => referenceKey(pullRequest.ref) === key)?.revision

  if (!revision) return yield* new DemoReviewFailed({ message: `No queued revision for ${key}` })

  yield* client.StartAgentReview({ pullRequest: reviewed, revision })

  const reviewing = client.WatchAgentReview({ pullRequest: reviewed })

  yield* until(
    Stream.zipLatest(reviewing, client.WatchThreads().pipe(threadLists)),
    ([state, threads]) => !jobBusy(state.job) || threads.some(({ forReview }) => forReview),
    `the Agent review of ${key} to start its Thread`,
  )

  const { review, job } = yield* until(
    reviewing,
    (state) => !jobBusy(state.job),
    `the Agent review of ${key} to finish`,
  )

  if (job.status === "finished" && review !== null) return review

  return yield* new DemoReviewFailed({
    message: `Agent review for ${key} did not finish: ${jobFailure(job) ?? job.status}`,
  })
})

export const seedDemoLeads = Effect.fnUntraced(function* (
  port: number,
  token: string,
  { named, chosen }: ReturnType<typeof demoThreadNames>,
  showcase: DemoShowcase,
) {
  const { client, thread } = yield* connectDemo(port, token, named)

  const awaited = standalone.map(([name]): string => name)

  const startedBy = Effect.fnUntraced(function* (
    {
      name,
      lead: look,
      mandate,
      rules,
      brief,
      reply,
      followUps = [],
    }: Pick<NewLead, "name" | "lead"> & {
      readonly mandate: string
      readonly rules: string
      readonly brief: string
      readonly reply: string
      readonly followUps?: ReadonlyArray<ScriptedTurn>
    },
    asked: ReadonlyArray<Asked>,
    after: ReadonlyArray<Tool | ((results: ReadonlyArray<string>) => ReadonlyArray<Tool>)>,
  ) {
    yield* Effect.forEach(asked, (one) => named(one.name, one.message, Effect.void))

    const lead = yield* named(
      name,
      name,
      client.CreateLead({
        checkout: { repository: demoRepository, baseBranch: "main" },
        harness: "pi",
        model: null,
        effort: null,
        permissionMode: null,
        place: localPlace,
        localSkills: false,
        name,
        lead: look,
      }),
    )

    yield* client.WriteNote({ threadId: lead.id, name: MANDATE_NOTE, text: mandate, version: 1 })
    yield* client.WriteNote({ threadId: lead.id, name: RULES_NOTE, text: rules, version: 1 })

    const tools = [...asked.map(createThread), ...after]

    showcase.leads.push(
      scriptedThread({
        name,
        turns: [
          [
            brief,
            [
              ...tools.map((tool) => ({ tools: Predicate.isFunction(tool) ? tool : [tool] })),
              { text: reply },
            ],
          ],
          ...followUps,
        ],
      }),
    )
    yield* client.SendMessage({
      messageId: crypto.randomUUID(),
      threadId: lead.id,
      message: brief,
      images: [],
      feedback: [],
    })

    awaited.push(...asked.map((one) => one.name))

    return lead
  })

  const greeter = yield* startedBy(
    {
      name: "Greeter",
      brief: greeterBrief,
      reply: `I’ve started a Thread for each piece. I’ll keep the ${threadLink("tests", leadKeepsWorking.name)} running while I review the README and health check changes.`,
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
      lead: { mark: "compass", color: "violet" },
      mandate:
        "The greeter repository: its README, its CI and its dependencies. Releases stay with me.",
      rules: "- Keep each PR to one change.\n- Run the tests before you open a PR.",
    },
    [
      leadKeepsWorking,
      leadAsks,
      checkCommand,
      ...showcase.ready.map(({ thread: { name, opening } }) => ({
        name,
        message: opening,
      })),
      ...(merged === undefined ? [] : [{ name: merged.title, message: merged.title }]),
      { name: mapGreeterCode.name, message: mapGreeterCode.opening },
    ],
    [],
  )

  yield* client.SendMessage({
    messageId: crypto.randomUUID(),
    threadId: greeter.id,
    message: rememberGreeter,
    images: [],
    feedback: [],
  })
  yield* startedBy(
    {
      name: "Docs",
      brief: docsBrief,
      reply: `The ${threadLink("setup guide", setupGuide)} is underway. Should we put future guides in docs/ or guides/? I noted moving the old ones for after that. A Thread is ${threadLink("planning", docsPlanner.name)} how to keep the docs fresh and will show you the plan.`,
      lead: { mark: "leaf", color: "emerald" },
      mandate: "The docs folder: keep it accurate and short.",
      rules: "- Plain words; no marketing.",
    },
    [
      { name: setupGuide, message: draftRunningLocally },
      { name: docsPlanner.name, message: docsPlanner.opening },
    ],
    [
      writeNote(
        "later.md",
        "Once the setup guide is in the folder the user picks, move the other guides there and fix the links to them.",
      ),
      asksAbout(setupGuide, asks(whereGuidesGo, ["docs/", "guides/"])),
    ],
  )

  yield* startedBy(
    {
      name: "Weather",
      brief: weatherBrief,
      reply: "Each piece has a Thread, and each needs one call from you first.",
      lead: { mark: "bird", color: "amber" },
      mandate: "The weather app: its forecast card, alerts and webhooks.",
      rules: "- Show me a mockup before you change a screen.",
    },
    [
      { name: nameAlert, message: "List the alerts the app sends." },
      { name: planRetries, message: "Find where webhooks are sent." },
      { name: redesignCard, message: "Find what draws the forecast card." },
      { name: stormPlanner.name, message: stormPlanner.opening },
    ],
    [
      asksAbout(nameAlert, asks("What should the storm alert be called?")),
      asksAbout(planRetries, retryDecision),
      glassTool("show_visualization", { title: "Forecast card layouts", html: forecastCards }),
      (results) => [asksAbout(redesignCard, cardDecision(shownVisualizationId(results)))],
      glassTool("ask_user", { decision: decisionJson(alertDecision) }),
    ],
  )

  yield* Effect.forEach(standalone, ([name, harness, message]) => thread(name, harness, message), {
    discard: true,
  })

  const listed = yield* until(
    client.WatchThreads().pipe(threadLists),
    (threads) =>
      threads.every(({ startedBy: starter, name }) => starter === null || chosen(name)) &&
      awaited.every((name) => threads.some((t) => t.name === name)),
    "every Lead's Threads and every standalone Thread to get its name",
  )

  const leadIds = new Set(listed.filter(({ lead }) => lead !== null).map(({ id }) => id))

  const resumable = new Set([
    ...standalone.map(([name]) => name),
    leadAsks.name,
    leadKeepsWorking.name,
    checkCommand.name,
  ])

  const settling = listed.filter(
    ({ id, name, startedBy: starter }) =>
      leadIds.has(id) || (starter !== null && leadIds.has(starter)) || resumable.has(name),
  )

  yield* Effect.forEach(
    settling,
    ({ id, name }) =>
      Effect.gen(function* () {
        const { turns } = yield* untilTurnsEnd(client, { id, name })

        if (resumable.has(name) && !Predicate.isTagged(turns[0]?.ended?.ending, "Done"))
          yield* new DemoTurnFailed({ message: "Could not prepare " + name })

        if (leadIds.has(id))
          yield* untilLeadHears(
            client,
            { id, name },
            listed.flatMap((one) =>
              one.startedBy === id && !planners.includes(one.name) ? [one.id] : [],
            ),
          )
      }),
    {
      concurrency: "unbounded",
      discard: true,
    },
  )
})

class DemoReviewFailed extends Data.TaggedError("DemoReviewFailed")<{ message: string }> {}

class DemoTurnFailed extends Data.TaggedError("DemoTurnFailed")<{ message: string }> {}

const pickDocsPlan = (label: string, message: string): ScriptedTurn => [
  `I approve the plan in the Doc ${DOCS_PLAN}:\n- ${whenDocBreaks} ${label}\n`,
  [
    { tools: [createThread({ name: label, message })] },
    {
      text: `Started ${threadLink("a Thread to build it", label)}: ${label}.`,
    },
  ],
]

export const scriptDocsChoices = (showcase: DemoShowcase) => {
  showcase.leads.push(
    scriptedThread({
      name: "Docs",
      turns: [
        [docsBrief, []],
        ...["docs/", "guides/"].flatMap((folder) =>
          [folder, folder.slice(0, -1), `For "${setupGuide}":\n- ${whereGuidesGo} ${folder}`].map(
            (answer): ScriptedTurn => {
              return [
                answer,
                [
                  { tools: [writeNote("guides.md", "Keep new guides in " + folder + ".")] },
                  { tools: [settles(setupGuide)] },
                  {
                    tools: [
                      createThread({
                        name: oneFolder,
                        message: `Move the old guides into ${folder} and fix the links to them.`,
                      }),
                    ],
                  },
                  {
                    text: `Recorded ${folder} in Notes and closed the ${threadLink("setup guide", setupGuide)}. Next is ${threadLink("moving the old guides", oneFolder)}, which I started.`,
                  },
                ],
              ]
            },
          ),
        ),
      ],
      startingWith: [
        pickDocsPlan(failThePr, "Add a CI check that fails when a command in docs/ breaks."),
        pickDocsPlan(warnOnPr, "Add a CI check that comments when a command in docs/ breaks."),
        pickDocsPlan(reviewDocsMonthly, "Write a monthly checklist for reviewing docs/."),
      ],
    }),
  )
}

const reviewerBrief = "Review the PRs that wait on me in api-gateway."

const seedNextKeyMix = Effect.fnUntraced(function* (
  client: Effect.Success<ReturnType<typeof connectDemo>>["client"],
  thread: Effect.Success<ReturnType<typeof connectDemo>>["thread"],
  named: ReturnType<typeof demoThreadNames>["named"],
  showcase: DemoShowcase,
) {
  yield* client.AddToQueue({
    references: [
      new PullRequestRef({ ...DEMO_REPOSITORY, number: 3 }),
      new PullRequestRef({ ...DEMO_GATEWAY_REPOSITORY, number: 3 }),
    ],
  })

  yield* thread("Pick the date format", "claude-code", "Ask me which date format to use.")

  showcase.leads.push(
    scriptedThread({
      name: "Gateway",
      turns: [
        [
          reviewerBrief,
          [
            {
              text: "I reviewed [#3](https://github.com/octo-org/api-gateway/pull/3), **Cache upstream responses**. It’s ready for you.\n\n- It only caches GET responses, for as long as the upstream’s `cache-control` allows.\n- The build passes, and I ran it against a slow upstream: the second request came back from the cache.\n- One thing to look at: it opens the cache on every request. That costs about 2 ms, so I left it.\n\nIt’s in your Queue.",
            },
          ],
        ],
      ],
    }),
  )

  const lead = yield* named(
    "Gateway",
    "Gateway",
    client.CreateLead({
      checkout: { repository: demoRepository, baseBranch: "main" },
      harness: "pi",
      model: null,
      effort: null,
      permissionMode: null,
      place: localPlace,
      localSkills: false,
      name: "Gateway",
      lead: { mark: "compass", color: "emerald" },
    }),
  )

  yield* client.WriteNote({
    threadId: lead.id,
    name: MANDATE_NOTE,
    text: "The api-gateway repository: review its PRs before I do.",
    version: 1,
  })
  yield* client.SendMessage({
    messageId: crypto.randomUUID(),
    threadId: lead.id,
    message: reviewerBrief,
    images: [],
    feedback: [],
  })
})

export const seedDemoThreads = Effect.fnUntraced(function* (
  port: number,
  token: string,
  named: ReturnType<typeof demoThreadNames>["named"],
  busy: number,
  showcase: DemoShowcase,
  holdGlobalChat: Effect.Effect<void, never, Scope.Scope>,
) {
  const { client, thread } = yield* connectDemo(port, token, named)

  const listed = yield* until(
    client.WatchThreads().pipe(threadLists),
    undefined,
    "the prepared Threads",
  )

  const find = (name: string) => {
    const found = listed.find((t) => t.name === name)

    if (found === undefined) throw new Error(`The prepared demo has no Thread named ${name}`)

    return found
  }

  const resume = (threadId: string, message: string) =>
    client.SendMessage({
      messageId: crypto.randomUUID(),
      threadId,
      message,
      images: [],
      feedback: [],
    })

  const greeter = find("Greeter")
  yield* client.ChangePermissionMode({
    threadId: find(checkCommand.name).id,
    permissionMode: "default",
  })

  const greeterFailed = client.WatchTranscript({ threadId: greeter.id }).pipe(
    Stream.scan(() => emptyTranscript, applyTranscriptUpdate),
    Stream.runForEach(({ turns }) => {
      const [reason] = turns.flatMap(({ ended }) =>
        ended?.ending._tag === "Failed" ? [ended.ending.reason] : [],
      )

      return reason === undefined
        ? Effect.void
        : Effect.fail(new DemoTurnFailed({ message: "Greeter's Turn failed: " + reason }))
    }),
  )

  return yield* Effect.gen(function* () {
    let firstClaudeRequest: number | undefined

    const scheduled = (name: string, message: string) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const { id } = find(name)
          const { promise, resolve } = Promise.withResolvers<void>()

          showcase.pendingReplies.set(message, () => {
            firstClaudeRequest ??= performance.now()

            return promise
          })

          return { name, id, release: resolve }
        }),
        ({ release }) =>
          Effect.sync(() => {
            release()
            showcase.pendingReplies.delete(message)
          }),
      ).pipe(Effect.tap(({ id }) => resume(id, message)))

    yield* Effect.scoped(
      Effect.gen(function* () {
        const { asking, failed } = yield* Effect.all(
          {
            asking: Effect.all(
              [
                scheduled(leadAsks.name, "Ask me which greeting test to fix first."),
                scheduled(checkCommand.name, "Run `pnpm test` to reproduce the cold start."),
              ],
              { concurrency: "unbounded" },
            ),
            failed: scheduled(
              "Check for outdated dependencies",
              failingPrompt + " to its latest major version.",
            ),
            lead: resume(
              find(leadKeepsWorking.name).id,
              keepWorkingPrompt + " Start with the greeting tests.",
            ),
            working: resume(find("Inspect the repository layout").id, keepWorkingPrompt),
          },
          { concurrency: "unbounded" },
        )

        yield* Effect.forEach(
          Array.from({ length: busy }, (_, index) => index + 1),
          (number) => thread(`scale/busy-${number}`, "pi", `${busyPrompt} (${number} of ${busy})`),
          { discard: true },
        )

        yield* seedNextKeyMix(client, thread, named, showcase)
        yield* holdGlobalChat
        yield* client.SendGlobalMessage({
          messageId: randomUUID(),
          message: "Ask me which PR to start with.",
          images: [],
          context: null,
        })

        for (const request of asking) {
          request.release()

          yield* until(
            client.WatchNeedsYou(),
            (items) => requestsOf(items, request.id).length > 0,
            `${request.name} to ask`,
          ).pipe(
            Effect.raceFirst(
              untilTurnsEnd(client, request, 2).pipe(
                Effect.andThen(
                  Effect.fail(
                    new DemoTurnFailed({ message: request.name + " ended without asking" }),
                  ),
                ),
              ),
            ),
          )
        }

        failed.release()
        const { turns } = yield* untilTurnsEnd(client, failed, 2)

        if (!Predicate.isTagged(turns.at(-1)?.ended?.ending, "Failed"))
          yield* new DemoTurnFailed({ message: "Expected the dependency check to fail" })

        yield* needsYouWhen(
          client,
          (items) =>
            asking.every(({ id }) => requestsOf(items, id).length > 0) &&
            listsUnfinished(failed.id)(items),
        )
      }),
    )

    yield* needsYouWhen(client, (items) => items.some(Predicate.isTagged("GlobalChat")))

    return firstClaudeRequest
  }).pipe(Effect.raceFirst(greeterFailed))
})

export const mergeDemoPullRequests = Effect.fnUntraced(function* (
  port: number,
  token: string,
  pullRequests: ReadonlyArray<{ readonly title: string; readonly pr: FakePullRequest }>,
) {
  const client = yield* demoClient(port, token)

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

  const expected = pullRequests.map(({ title, pr }) => ({
    branch: demoBranch(title),
    key: referenceKey(new PullRequestRef(pr)),
  }))

  yield* until(
    Stream.zipLatestAll(
      client.WatchThreads().pipe(threadLists),
      client.WatchThreadPullRequests().pipe(listValues),
      watchSettledIds(client),
    ),
    ([threads, links, settled]) => {
      const branches = new Map(threads.map(({ id, branch }) => [id, branch]))
      const settledIds = new Set(settled)

      const mergedBranches = new Map(
        links
          .filter(
            ({ state, threadId }) =>
              Predicate.isTagged(state, "Merged") && settledIds.has(threadId),
          )
          .map(({ ref, threadId }) => [referenceKey(ref), branches.get(threadId)]),
      )

      return expected.every(({ branch, key }) => mergedBranches.get(key) === branch)
    },
    "every merged PR to be linked to its Settled Thread",
  )
})
