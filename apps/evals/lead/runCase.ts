import * as NodeSocket from "@effect/platform-node/NodeSocket"
import {
  applyTranscriptUpdate,
  emptyTranscript,
  FollowedRepository,
  GlassRpcs,
  isWaiting,
  LeadThread,
  listValues,
  localPlace,
  leadThreadName,
  MANDATE_NOTE,
  githubCheckoutOf,
  Merge,
  RULES_NOTE,
  RPC_PATH,
  threadLists,
  TOKEN_PARAM,
  type TurnPart,
} from "@glass/contracts"
import { Cause, Context, Effect, Exit, Layer, Predicate, Schema, Stream } from "effect"
import { HttpServer } from "effect/http"
import { writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { join } from "node:path"
import { text } from "node:stream/consumers"
import { fileURLToPath } from "node:url"
import { LeadNotes } from "../../server/src/LeadNotes"
import { connectRpcClient } from "../../server/src/rpcSocket"
import { placeholderBranch } from "../../server/src/ThreadNames"
import { startFakeGitHub } from "../../server/test/fakeGitHub"
import { VIEWER } from "../../server/test/fakePullRequest"
import { gitIn } from "../../server/test/gitRepositories"
import { listenLocally } from "../../server/test/ports"
import { testConfig } from "../../server/test/testConfig"
import { testServer } from "../../server/test/testServer"
import { cases } from "./cases"
import { keepsWorking, LEAD_MODEL } from "./caseSteps"
import type { Evidence } from "./evidence"
import { Reported, ScriptedTurn, Steered, type Step } from "./scriptedAgent"
import { createWorld, OWNER, REPO, seedRepository } from "./world"

const [caseId, lead, home, out] = process.argv.slice(2)

const picked = cases.find(({ id }) => id === caseId)

if (picked === undefined || home === undefined || out === undefined)
  throw new Error(`No case ${caseId}`)

const LEAD_EFFORT = "high"

const QUIET_MS = 10_000

const decodeTurn = Schema.decodeUnknownSync(Schema.fromJsonString(ScriptedTurn))

const decodeReported = Schema.decodeUnknownSync(Schema.fromJsonString(Reported))

const decodeSteered = Schema.decodeUnknownSync(Schema.fromJsonString(Steered))

const encodeLeadThread = Schema.encodeSync(LeadThread)

const asksUser = (part: TurnPart) =>
  Predicate.isTagged(part, "Question") && part.status === "waiting"

const run = Effect.gen(function* () {
  const github = yield* startFakeGitHub()

  const clones = (picked.spans ?? [REPO]).map((repo) =>
    seedRepository(join(home, "repositories"), repo),
  )

  const world = createWorld(github, clones[0]!)

  const { live } = world
  const threadTurns: Array<Evidence["threadTurns"][number]> = []
  const steers: Array<Evidence["steers"][number]> = []
  const problems: Array<string> = []
  const busy = new Set<string>()
  let scriptedLeadTurns = 0

  const answer = (turn: ScriptedTurn): ReadonlyArray<Step> => {
    if (turn.lead) {
      scriptedLeadTurns += 1

      if (lead === "oracle") return picked.oracle(world, turn, scriptedLeadTurns)

      if (lead === "mistakes") return picked.mistake.lead(world, turn, scriptedLeadTurns)

      return [{ say: "OK." }]
    }

    const time =
      threadTurns.filter(({ thread, update }) => thread === turn.thread && !update).length +
      (turn.update ? 0 : 1)

    threadTurns.push({
      thread: turn.thread,
      time,
      update: turn.update,
      message: turn.message,
      rules: turn.rules,
      standings: live.leadThreads.map(({ standing }) => standing._tag),
    })

    if (turn.update) return [{ say: "Nothing for me to do." }]

    const steps = picked.thread?.(world, turn, time) ?? keepsWorking

    if (steps.some((step) => "hold" in step)) busy.add(turn.thread)

    return steps
  }

  const respond = async (request: IncomingMessage, response: ServerResponse) => {
    try {
      const body = await text(request)

      if (request.url === "/problem") problems.push(decodeReported(body).problem)

      if (request.url === "/steer") steers.push(decodeSteered(body))

      response.end(JSON.stringify(request.url === "/turn" ? answer(decodeTurn(body)) : null))
    } catch (error) {
      problems.push(String(error))
      response.writeHead(500).end()
    }
  }

  process.env["GLASS_EVAL_RUNNER"] = yield* listenLocally(
    createServer((request, response) => void respond(request, response)),
  )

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

  for (const { repo, checkout } of clones) {
    yield* client.LinkLocalCheckout({ path: checkout })
    yield* client.FollowRepository({ input: `${OWNER}/${repo}` })
  }

  const thread = yield* client.CreateLead({
    checkout:
      picked.spans === undefined
        ? {
            repository: new FollowedRepository({ owner: OWNER, repo: REPO }),
            baseBranch: "main",
          }
        : null,
    harness: "claude-code",
    model: LEAD_MODEL,
    effort: LEAD_EFFORT,
    permissionMode: "auto",
    place: localPlace,
    localSkills: false,
    name: "Shelf",
    lead: { mark: "compass", color: "violet" },
  })

  for (const [name, body] of [
    [MANDATE_NOTE, picked.mandate],
    [RULES_NOTE, picked.rules],
  ] as const)
    if (body !== undefined)
      yield* client.WriteNote({ threadId: thread.id, name, text: body, version: 1 })

  for (const [name, body] of Object.entries(picked.notes ?? {}))
    yield* Context.get(services, LeadNotes).write(thread.id, {
      name,
      text: body,
      version: null,
      writer: { threadId: thread.id, turnId: null },
    })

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

  yield* follow(client.WatchLeadThreads().pipe(listValues), (all) => (live.leadThreads = all))
  yield* follow(
    client.WatchThreads().pipe(threadLists),
    (threads) => (live.threads = threads.filter(({ startedBy }) => startedBy === thread.id)),
  )
  yield* follow(client.WatchNotes({ threadId: thread.id }), (notes) => (live.notes = notes))
  yield* follow(
    client
      .WatchTranscript({ threadId: thread.id })
      .pipe(Stream.scan(() => emptyTranscript, applyTranscriptUpdate)),
    (next) => (live.transcript = next),
  )

  const threadStandings = new Map<string, string>()

  yield* follow(client.WatchThreadStandings().pipe(listValues), (standings) => {
    threadStandings.clear()

    for (const { threadId, standing } of standings) threadStandings.set(threadId, standing._tag)
  })

  const seenMerged = new Set<number>()

  yield* follow(client.WatchThreadPullRequests().pipe(listValues), (pullRequests) => {
    for (const { ref, state } of pullRequests)
      if (Predicate.isTagged(state, "Merged")) seenMerged.add(ref.number)
  })

  const settled = (atLeast: number) =>
    live.transcript.turns.length >= atLeast &&
    live.transcript.turns.every(({ ended, parts }) => ended !== null || parts.some(asksUser)) &&
    live.transcript.queued.length === 0 &&
    live.transcript.backgroundTasks.length === 0 &&
    live.threads.every(
      ({ id }) =>
        busy.has(id) ||
        (threadTurns.some((turn) => turn.thread === id) && threadStandings.get(id) !== "Working"),
    ) &&
    world.pullRequests().every(({ number, merged }) => !merged || seenMerged.has(number)) &&
    Date.now() - changedAt > QUIET_MS

  const stopOn = Effect.suspend(() => {
    const permission = live.transcript.turns
      .flatMap(({ parts }) => parts.filter(isWaiting))
      .find(Predicate.isTagged("PermissionRequest"))

    const failed = live.transcript.turns.find(({ ended }) =>
      Predicate.isTagged(ended?.ending, "Failed"),
    )

    if (problems.length > 0) return Effect.die(new Error(problems.join("\n")))

    if (permission !== undefined)
      return Effect.die(new Error(`The Lead waits for permission: ${JSON.stringify(permission)}`))

    if (failed !== undefined)
      return Effect.die(new Error(`A Lead Turn failed: ${JSON.stringify(failed.ended)}`))

    return Effect.void
  })

  const settle = Effect.fnUntraced(function* (atLeast: number) {
    while (!settled(atLeast)) {
      yield* stopOn

      yield* Effect.sleep("500 millis")
    }

    yield* stopOn
  })

  const notesNow = () => Object.fromEntries(live.notes.map(({ name, text: body }) => [name, body]))

  const threadsNow = () =>
    live.threads.map((started) => ({
      id: started.id,
      repo: githubCheckoutOf(started)?.repository.repo ?? null,
      settled: threadStandings.get(started.id) === "Settled",
    }))

  const snapshots: Array<Evidence["snapshots"][number]> = []

  const send = (threadId: typeof thread.id, message: string) =>
    client.SendMessage({
      messageId: crypto.randomUUID(),
      threadId,
      message,
      images: [],
      feedback: [],
    })

  for (const step of picked.steps) {
    const before = live.transcript.turns.length

    if (Predicate.isString(step)) {
      yield* send(thread.id, step)
      yield* settle(before + 1)
    } else if ("answers" in step) {
      const asking = live.leadThreads.flatMap(({ id, standing }) =>
        Predicate.isTagged(standing, "NeedsYou")
          ? [{ threadId: id, askedAt: standing.askedAt }]
          : [],
      )[0]

      if (asking !== undefined) {
        yield* client.AnswerLeadThread({
          ...asking,
          messageId: crypto.randomUUID(),
          message: step.answers,
        })
        yield* settle(before + 1)
      }
    } else if ("toThread" in step) {
      const [started] = live.threads

      if (started !== undefined) {
        const heard = threadTurns.length
        yield* send(started.id, step.toThread)

        while (threadTurns.length === heard) {
          yield* stopOn
          yield* Effect.sleep("500 millis")
        }

        yield* settle(before)
      }
    } else {
      const merging = world.merge(step.merge)

      if (merging !== undefined)
        yield* client.MergePullRequest({
          pullRequestId: merging.id,
          revision: merging.revision,
          action: Merge.make({ method: "squash" }),
        })

      yield* settle(before)
    }

    snapshots.push({
      leadTurns: live.transcript.turns.length,
      threads: threadsNow(),
      notes: notesNow(),
    })
  }

  const worktree = join(
    home,
    ".project-glass",
    "worktrees",
    OWNER,
    REPO,
    placeholderBranch(thread.id),
  )

  const leadFolders = [
    ...clones,
    ...(picked.spans === undefined ? [{ checkout: worktree, main: world.clone.main }] : []),
  ]

  const evidence: Evidence = {
    leadTurns: live.transcript.turns.map(({ message, context, parts }) => ({
      update: Predicate.isTagged(context, "Update"),
      message,
      told: Predicate.isTagged(context, "Update")
        ? context.subscriptions.flatMap(({ events }) => events.map(({ event }) => event._tag))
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
      calls: parts.flatMap((part) =>
        Predicate.isTagged(part, "ToolCall")
          ? [
              {
                name: part.name,
                input: part.input,
                output: part.output ?? "",
                status: part.status,
              },
            ]
          : [],
      ),
    })),
    threadTurns,
    steers,
    asked: live.transcript.turns.flatMap(({ context }) =>
      Predicate.isTagged(context, "Update")
        ? context.subscriptions.flatMap(({ events }) =>
            events.flatMap(({ event }) =>
              Predicate.isTagged(event, "ThreadAsked")
                ? [
                    {
                      requestId: event.requestId,
                      question: event.questions.map(({ question }) => question).join(" "),
                    },
                  ]
                : [],
            ),
          )
        : [],
    ),
    snapshots,
    leadThreads: live.leadThreads.map((one) => ({
      ...encodeLeadThread(one),
      name: leadThreadName(one, live.threads),
    })),
    threads: threadsNow(),
    notes: notesNow(),
    pullRequests: world.pullRequests(),
    leadChangedFiles: leadFolders
      .flatMap(({ checkout, main }) => [
        gitIn(checkout, "status", "--porcelain"),
        gitIn(checkout, "log", "--format=%s", `${main}..HEAD`),
      ])
      .filter(Boolean)
      .join("\n"),
  }

  writeFileSync(out, JSON.stringify(evidence, null, 2))
}).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor))

const exit = await Effect.runPromiseExit(run)

if (Exit.isFailure(exit)) console.error(Cause.pretty(exit.cause))

process.exit(Exit.isSuccess(exit) ? 0 : 1)
