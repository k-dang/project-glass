import * as NodeSocket from "@effect/platform-node/NodeSocket"
import {
  applyTranscriptUpdate,
  emptyTranscript,
  FollowedRepository,
  GlassRpcs,
  isWaiting,
  Issue,
  listValues,
  localPlace,
  MANDATE_NOTE,
  RULES_NOTE,
  RPC_PATH,
  threadLists,
  TOKEN_PARAM,
  type Transcript,
  type TurnPart,
} from "@glass/contracts"
import { Cause, Context, Effect, Exit, Layer, Predicate, Schema, Stream } from "effect"
import { HttpServer } from "effect/http"
import { writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { text } from "node:stream/consumers"
import { fileURLToPath } from "node:url"
import { connectRpcClient } from "../../server/src/rpcSocket"
import { startFakeGitHub } from "../../server/test/fakeGitHub"
import { VIEWER } from "../../server/test/fakePullRequest"
import { gitIn } from "../../server/test/gitRepositories"
import { testConfig, testServer } from "../../server/test/testServer"
import { cases } from "./cases"
import type { Evidence } from "./evidence"
import { Reported, ScriptedTurn, type Step } from "./scriptedAgent"
import { createWorld, OWNER, REPO, seedShelf } from "./world"

const [caseId, lead, home, out] = process.argv.slice(2)

const picked = cases.find(({ id }) => id === caseId)

if (picked === undefined || home === undefined || out === undefined)
  throw new Error(`No case ${caseId}`)

const LEAD_MODEL = "claude-opus-5-5"

const LEAD_EFFORT = "high"

const QUIET_MS = 10_000

const ACT_REACHES_LEAD_MS = 90_000

const repository = new FollowedRepository({ owner: OWNER, repo: REPO })

const decodeTurn = Schema.decodeUnknownSync(Schema.fromJsonString(ScriptedTurn))

const decodeReported = Schema.decodeUnknownSync(Schema.fromJsonString(Reported))

const encodeIssue = Schema.encodeSync(Issue)

const asksUser = (part: TurnPart) =>
  Predicate.isTagged(part, "Question") && part.status === "waiting"

const toolName = (name: string) => name.split("__").at(-1) ?? name

const run = Effect.gen(function* () {
  const github = yield* startFakeGitHub()

  const world = createWorld(
    github,
    seedShelf(join(home, "repositories")),
    process.env["EVAL_GH_STATE"]!,
  )

  const { live } = world
  const threadTurns: Array<Evidence["threadTurns"][number]> = []
  const problems: Array<string> = []
  const busy = new Set<string>()
  const leadScripted = { turns: 0 }

  const answer = (turn: ScriptedTurn): ReadonlyArray<Step> => {
    if (turn.lead) {
      leadScripted.turns += 1

      return lead === "oracle" ? picked.oracle(world, turn, leadScripted.turns) : [{ say: "OK." }]
    }

    const time =
      threadTurns.filter(({ thread, update }) => thread === turn.thread && !update).length +
      (turn.update ? 0 : 1)

    threadTurns.push({
      thread: turn.thread,
      time,
      update: turn.update,
      message: turn.message,
      issues: live.issues.map(({ number, standing }) => ({ number, standing: standing._tag })),
    })

    if (turn.update) return [{ say: "Nothing for me to do." }]

    const steps = picked.thread(world, turn, time)

    if (steps.some((step) => "hold" in step || "background" in step)) busy.add(turn.thread)

    return steps
  }

  const respond = async (request: IncomingMessage, response: ServerResponse) => {
    try {
      const body = await text(request)

      if (request.url === "/problem") problems.push(decodeReported(body).problem)

      response.end(JSON.stringify(request.url === "/turn" ? answer(decodeTurn(body)) : null))
    } catch (error) {
      problems.push(String(error))
      response.writeHead(500).end()
    }
  }

  const runner = createServer((request, response) => void respond(request, response))

  yield* Effect.acquireRelease(
    Effect.promise(
      () => new Promise<void>((listening) => runner.listen(0, "127.0.0.1", listening)),
    ),
    () => Effect.sync(() => runner.close()),
  )

  // SAFETY: a server listening on a TCP port has an AddressInfo.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- See SAFETY above.
  process.env["GLASS_EVAL_RUNNER"] = `http://127.0.0.1:${(runner.address() as AddressInfo).port}`

  const services = yield* Layer.build(
    testServer().pipe(
      Layer.provide(
        testConfig({
          GLASS_TOKEN: "eval-token",
          GLASS_HOME: home,
          GH_TOKEN: VIEWER.token,
          GLASS_GITHUB_API_URL: github.url,
          GLASS_AGENT_HOST_BUNDLE: fileURLToPath(
            new URL("../dist/leadEvalHost.mjs", import.meta.url),
          ),
        }),
      ),
    ),
  )

  const baseUrl = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address)

  const client = yield* connectRpcClient(
    GlassRpcs,
    `${baseUrl.replace(/^http/, "ws")}${RPC_PATH}?${TOKEN_PARAM}=eval-token`,
  )

  picked.before?.(world)
  yield* client.LinkLocalCheckout({ path: world.clone.checkout })
  yield* client.FollowRepository({ input: `${OWNER}/${REPO}` })

  const thread = yield* client.CreateLead({
    repository,
    baseBranch: "main",
    harness: "claude-code",
    model: LEAD_MODEL,
    effort: LEAD_EFFORT,
    permissionMode: "auto",
    place: localPlace,
    skillPacks: [],
    localSkills: false,
    name: "Shelf",
    mark: "compass",
  })

  for (const [name, body] of [
    [MANDATE_NOTE, picked.mandate],
    [RULES_NOTE, picked.rules],
  ] as const)
    if (body !== undefined)
      yield* client.WriteNote({ threadId: thread.id, name, text: body, version: 1 })

  let transcript: Transcript = emptyTranscript
  let changedAt = Date.now()

  const follow = <A, E>(stream: Stream.Stream<A, E>, take: (value: A) => void) =>
    stream.pipe(
      Stream.runForEach((value) =>
        Effect.sync(() => {
          take(value)
          changedAt = Date.now()
        }),
      ),
      Effect.catchCause((cause) => Effect.sync(() => problems.push(String(cause)))),
      Effect.forkScoped,
    )

  yield* follow(client.WatchIssues().pipe(listValues), (issues) => (live.issues = issues))
  yield* follow(
    client.WatchThreads().pipe(threadLists),
    (threads) => (live.threads = threads.filter(({ startedBy }) => startedBy === thread.id)),
  )
  yield* follow(client.WatchNotes({ threadId: thread.id }), (notes) => (live.notes = notes))
  yield* follow(
    client
      .WatchTranscript({ threadId: thread.id })
      .pipe(Stream.scan(() => emptyTranscript, applyTranscriptUpdate)),
    (next) => {
      transcript = next
      live.turns = next.turns
    },
  )

  const threadStandings = new Map<string, string>()

  yield* follow(client.WatchThreadStandings().pipe(listValues), (standings) => {
    threadStandings.clear()

    for (const { threadId, standing } of standings) threadStandings.set(threadId, standing._tag)
  })

  const settled = (atLeast: number) =>
    transcript.turns.length >= atLeast &&
    transcript.turns.every(({ ended, parts }) => ended !== null || parts.some(asksUser)) &&
    transcript.queued.length === 0 &&
    transcript.backgroundTasks.length === 0 &&
    live.threads.every(
      ({ id }) =>
        busy.has(id) ||
        (threadTurns.some((turn) => turn.thread === id) && threadStandings.get(id) !== "Working"),
    ) &&
    live.issues.every(
      ({ standing }) => !Predicate.isTagged(standing, "InProgress") || !standing.review?.pending,
    ) &&
    Date.now() - changedAt > QUIET_MS

  const stopOn = Effect.suspend(() => {
    const permission = transcript.turns
      .flatMap(({ parts }) => parts.filter(isWaiting))
      .find(Predicate.isTagged("PermissionRequest"))

    const failed = transcript.turns.find(({ ended }) => Predicate.isTagged(ended?.ending, "Failed"))

    if (problems.length > 0) return Effect.die(new Error(problems.join("\n")))

    if (permission !== undefined)
      return Effect.die(new Error(`The Lead waits for permission: ${JSON.stringify(permission)}`))

    if (failed !== undefined)
      return Effect.die(new Error(`A Lead Turn failed: ${JSON.stringify(failed.ended)}`))

    return Effect.void
  })

  const settle = Effect.fnUntraced(function* (atLeast: number, within = Number.POSITIVE_INFINITY) {
    const from = Date.now()

    while (!settled(atLeast)) {
      yield* stopOn

      if (transcript.turns.length < atLeast && Date.now() - from > within)
        yield* Effect.die(new Error("Glass never told the Lead about the change"))

      yield* Effect.sleep("500 millis")
    }

    yield* stopOn
  })

  const notesNow = () => Object.fromEntries(live.notes.map(({ name, text: body }) => [name, body]))

  const firstChoice = () =>
    live.issues.flatMap(({ standing }) =>
      Predicate.isTagged(standing, "NeedsYou") ? (standing.choices ?? []) : [],
    )[0]

  yield* client.ListPullRequests()
  yield* settle(0)

  const notesBefore = notesNow()
  const snapshots: Array<Evidence["snapshots"][number]> = []

  for (const step of picked.steps) {
    const before = transcript.turns.length

    const message = "say" in step ? step.say : "pick" in step ? firstChoice() : undefined

    if ("pick" in step && message === undefined) break

    if (message !== undefined) {
      yield* client.SendMessage({
        threadId: thread.id,
        message,
        images: [],
        feedback: [],
      })
      yield* settle(before + 1)
    } else if ("act" in step) {
      const askedToMerge = live.issues.some(
        ({ standing }) => Predicate.isTagged(standing, "NeedsYou") && standing.merge !== undefined,
      )

      if (!askedToMerge) break

      yield* Effect.try(() => step.act(world)).pipe(Effect.orDie)
      yield* client.ListPullRequests()
      yield* settle(before + 1, ACT_REACHES_LEAD_MS)
    }

    snapshots.push({ leadTurns: transcript.turns.length, notes: notesNow() })
  }

  const folder = join(
    home,
    ".project-glass",
    "worktrees",
    OWNER,
    REPO,
    `agent/${thread.id.slice(0, 8)}`,
  )

  const evidence: Evidence = {
    case: picked.id,
    leadTurns: transcript.turns.map(({ message, context, parts, ended }) => ({
      update: Predicate.isTagged(context, "Update"),
      message,
      told: Predicate.isTagged(context, "Update")
        ? [
            ...context.subscriptions.flatMap(({ events }) => events.map(({ event }) => event._tag)),
            ...(context.mergeReviews === undefined ? [] : ["MergeReview"]),
          ]
        : [],
      text: parts
        .flatMap((part) => {
          if (Predicate.isTagged(part, "Question"))
            return part.questions.map(
              ({ question, options }) =>
                `[Asked in a question card: ${question} (${options.map(({ label }) => label).join(", ")})]`,
            )

          return Predicate.isTagged(part, "Text") && part.text.trim() !== "" ? [part.text] : []
        })
        .join("\n\n"),
      ending: ended?.ending._tag ?? "Running",
      calls: parts.flatMap((part) =>
        Predicate.isTagged(part, "ToolCall")
          ? [
              {
                name: toolName(part.name),
                input: part.input,
                output: part.output ?? "",
                status: part.status,
              },
            ]
          : [],
      ),
    })),
    threadTurns,
    snapshots,
    issues: live.issues.map((issue) => encodeIssue(issue)),
    threads: live.threads.map(({ id, name, issue }) => ({ id, name, issue })),
    notesBefore,
    notes: notesNow(),
    pullRequests: world.pullRequests(),
    leadChangedFiles: [
      gitIn(folder, "status", "--porcelain"),
      gitIn(folder, "log", "--format=%s", `${world.clone.main}..HEAD`),
    ]
      .filter(Boolean)
      .join("\n"),
    ghCalls: [],
  }

  writeFileSync(out, JSON.stringify(evidence, null, 2))
}).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor))

const exit = await Effect.runPromiseExit(run)

if (Exit.isFailure(exit)) console.error(Cause.pretty(exit.cause))

process.exit(Exit.isSuccess(exit) ? 0 : 1)
