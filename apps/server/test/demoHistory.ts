import {
  type AgentHarness,
  AgentReviewTurn,
  Decision,
  FollowedRepository,
  Hotspot,
  type Image,
  LeadQuestion,
  LowAttentionFile,
  localPlace,
  MANDATE_NOTE,
  PartSet,
  type PermissionMode,
  PresentedPlan,
  PullRequestRef,
  PullRequestSummary,
  referenceKey,
  repositoryKey,
  RULES_NOTE,
  StartedByLead,
  startingPermissionMode,
  TextPart,
  ThinkingPart,
  Thread,
  ThreadFinishedEvent,
  ThreadStarted,
  ThreadSubject,
  TurnDone,
  type TurnContext,
  TurnEnded,
  type TurnPart,
  Update,
  workplaceOf,
} from "@glass/contracts"
import { DateTime, Effect, Predicate, Schema, Struct, Tracer } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { ActivityLog } from "../src/ActivityLog"
import { acceptedReviewOf, SUBMIT_REVIEW_TOOL } from "../src/agentHost/reviewTools"
import { GLASS_MCP_PREFIX, runningToolCall, toolOutput } from "../src/agentHost/toolCalls"
import { agentReviewInstructions, agentReviewPrompt } from "../src/agentReviewPrompt"
import { diffLinesOn, fitToDiff } from "../src/AgentReviews"
import { EventLog } from "../src/EventLog"
import { GitHubClient } from "../src/github/GitHubClient"
import { GlassDocs } from "../src/GlassDocs"
import { LeadNotes } from "../src/LeadNotes"
import { questionColumn } from "../src/leadQuestions"
import { NewId } from "../src/NewId"
import { type LeadMandate, prompt, promptText } from "../src/prompt"
import { reviewColumns } from "../src/reviewHosting"
import { ServerConfig } from "../src/ServerConfig"
import { SettingsStore } from "../src/SettingsStore"
import { leadThreadKinds } from "../src/StartedWork"
import { Subscriptions } from "../src/Subscriptions"
import { encodeBranchNaming, Named } from "../src/threadBranchNaming"
import { repositoryColumns } from "../src/threadRows"
import { Transcripts } from "../src/Transcripts"
import { deliveredOf, isTelling } from "../src/updateDelivery"
import { pendingOf, updated } from "../src/Updates"
import { withBootstrap } from "../src/visualizationPage"
import { demoPiSession, piSessionsOf } from "./demoPiSession"
import { demoBranch } from "./demoPullRequests"
import {
  type Asked,
  type DemoLead,
  demoHistory,
  demoLeads,
  demoModelReply,
  demoRepository,
  type DemoShowcase,
  standalone,
} from "./demoThread"
import { seedDemoToDos } from "./demoToDos"
import { addDemoWorktree, demoBranchIn } from "./demoWorktrees"
import { replyTo } from "./fakeAnthropic"
import {
  FAKE_PI_MODEL,
  type FakeModelDelta,
  type FakeModelRequest,
  textOf,
} from "./fakeModelProvider"

const HISTORY_SPACING_MINUTES = 90

const RECENT_MINUTES = 10

const storedJson = <S extends Schema.Encoder<unknown>>(schema: S) =>
  Schema.encodeSync(Schema.fromJsonString(schema))

const columnsOf = {
  hotspots: storedJson(Schema.Array(Hotspot)),
  lowAttention: storedJson(Schema.Array(LowAttentionFile)),
  summary: storedJson(PullRequestSummary),
  thread: storedJson(Schema.Struct({ thread: Thread })),
  presentedPlan: storedJson(PresentedPlan),
}

interface Member {
  readonly thread: Thread
  readonly folder: string
  readonly asks: FakeModelRequest["messages"][number][]
  readonly session: ReturnType<typeof demoPiSession>
  readonly tools: ReadonlyArray<string>
  readonly lead: Led | null
  readonly mandate: LeadMandate | null
}

interface Led {
  readonly member: Member
  readonly rules: string
  readonly brief: string
}

interface Said {
  readonly message: string
  readonly images?: ReadonlyArray<Image>
  readonly context?: TurnContext | null
}

type ToolCall = Extract<FakeModelDelta, { readonly toolCall: unknown }>["toolCall"]

const joined = (deltas: ReadonlyArray<FakeModelDelta>, key: "text" | "thinking") =>
  deltas.map((delta) => (Predicate.hasProperty(delta, key) ? String(delta[key]) : "")).join("")

const passes = TestClock.adjust("1 second")

export const seedDemoHistory = Effect.fnUntraced(function* ({
  checkout,
  piSessions,
  reviewed,
  showcase,
}: {
  readonly checkout: string
  readonly piSessions: string
  readonly reviewed: PullRequestRef
  readonly showcase: DemoShowcase
}) {
  const sql = yield* SqlClient.SqlClient
  const transcripts = yield* Transcripts
  const eventLog = yield* EventLog
  const subscriptions = yield* Subscriptions
  const notes = yield* LeadNotes
  const docs = yield* GlassDocs
  const activityLog = yield* ActivityLog
  const github = yield* GitHubClient
  const newId = yield* NewId
  const { dataDirectory } = yield* ServerConfig
  const { reviewPrompt } = yield* (yield* SettingsStore).read()
  const history = demoHistory(showcase)
  const leads = demoLeads(showcase)
  const modelReply = demoModelReply({ ...showcase, leads: leads.map(({ script }) => script) })

  const replyOf = ({ thread, asks, tools }: Member): ReadonlyArray<FakeModelDelta> => {
    if (thread.harness !== "claude-code")
      return modelReply({
        model: "gpt-test",
        messages: asks,
        tools: tools.map((name) => ({ function: { name } })),
      })

    const reply = replyTo({
      messages: [{ role: "user", content: textOf(asks.at(-1)) }],
      tools: [{}],
    })

    if (reply.type !== "text") throw new Error(`${thread.name} needs a reply in words`)

    return [{ text: reply.text }]
  }

  const question = (threadId: string, asked: LeadQuestion) =>
    sql`UPDATE thread SET ${sql.update(questionColumn(asked))} WHERE id = ${threadId}`

  const runTool = (member: Member, { name, arguments: args, ran }: ToolCall) => {
    const { thread, folder, lead } = member
    const file = (path: string) => join(folder, path)
    const { id } = thread

    const given = <A>(fields: Schema.Decoder<A>) => Schema.decodeUnknownSync(fields)(args)

    const tools = {
      bash: () =>
        Effect.sync(() => {
          if (ran === undefined)
            throw new Error(`The demo doesn't say what this prints: ${JSON.stringify(args)}`)

          ran.changes?.(folder)

          return ran.prints
        }),
      read: () =>
        Effect.sync(() =>
          readFileSync(file(given(Schema.Struct({ path: Schema.String })).path), "utf8"),
        ),
      write: () =>
        Effect.sync(() => {
          const { path, content } = given(
            Schema.Struct({ path: Schema.String, content: Schema.String }),
          )

          mkdirSync(dirname(file(path)), { recursive: true })
          writeFileSync(file(path), content)

          return `Successfully wrote to ${path}`
        }),
      edit: () =>
        Effect.sync(() => {
          const { path, edits } = given(
            Schema.Struct({
              path: Schema.String,
              edits: Schema.Array(
                Schema.Struct({ oldText: Schema.String, newText: Schema.String }),
              ),
            }),
          )

          const edited = edits.reduce(
            (text, { oldText, newText }) => {
              if (!text.includes(oldText)) throw new Error(`${path} has no "${oldText}"`)

              return text.replace(oldText, () => newText)
            },
            readFileSync(file(path), "utf8"),
          )

          writeFileSync(file(path), edited)

          return `Successfully replaced ${edits.length} block(s) in ${path}.`
        }),
      create_thread: () => {
        const asked = given(
          Schema.Struct({
            name: Schema.String,
            message: Schema.String,
            harness: Schema.Literals(["pi", "claude-code"]),
          }),
        )

        return startWork(asked, member).pipe(
          Effect.map((started) => columnsOf.thread({ thread: started })),
        )
      },
      write_note: () => {
        const { name: note, text } = given(
          Schema.Struct({ name: Schema.String, text: Schema.String }),
        )

        return Effect.gen(function* () {
          const saved = yield* notes.write(lead?.member.thread.id ?? id, {
            name: note,
            text,
            version: null,
            writer: { threadId: id, turnId: yield* transcripts.runningTurn(id) },
          })

          return JSON.stringify({
            note: {
              ...Struct.pick(saved, ["name", "changedBy", "version"]),
              characters: saved.text.length,
              changedAt: DateTime.formatIso(saved.changedAt),
            },
          })
        })
      },
      ask_user: () => {
        const { threadId = id, decision } = given(
          Schema.Struct({
            threadId: Schema.optionalKey(Schema.String),
            decision: Schema.toCodecJson(Decision),
          }),
        )

        return DateTime.now.pipe(
          Effect.flatMap((askedAt) => question(threadId, { decision, askedAt })),
          Effect.as(JSON.stringify({ asking: true })),
        )
      },
      present_plan: () => {
        const { doc, plan } = given(
          Schema.Struct({ doc: Schema.String, plan: Schema.toCodecJson(Decision) }),
        )

        return Effect.gen(function* () {
          const asked = { planDoc: doc, decision: plan, askedAt: yield* DateTime.now }
          yield* question(id, asked)

          return columnsOf.presentedPlan({ threadId: id, asked })
        })
      },
      save_glass_doc: () =>
        docs
          .save({
            ...given(Schema.Struct({ name: Schema.String, text: Schema.String })),
            replace: false,
          })
          .pipe(Effect.map((saved) => JSON.stringify(saved))),
      show_visualization: () => {
        const { title, html } = given(Schema.Struct({ title: Schema.String, html: Schema.String }))
        const visualization = { id: newId(title), title }

        return sql`INSERT INTO visualization ${sql.insert({
          id: visualization.id,
          thread_id: id,
          html: withBootstrap(html),
        })}`.pipe(Effect.as(JSON.stringify({ visualization, message: "The user sees this page." })))
      },
      pin_highlight: () =>
        Effect.succeed(JSON.stringify({ message: "Pinned to your Thread's Highlights." })),
      settle_thread: () => {
        const { threadId } = given(Schema.Struct({ threadId: Schema.String }))

        return DateTime.now.pipe(
          Effect.flatMap(
            (at) =>
              sql`UPDATE thread SET settled_at = ${DateTime.formatIso(at)} WHERE id = ${threadId}`,
          ),
          Effect.as(JSON.stringify({ settled: true })),
        )
      },
      [SUBMIT_REVIEW_TOOL]: () => Effect.succeed("Glass has your Agent review. End your Turn now."),
    } satisfies Record<string, () => Effect.Effect<string, unknown>>

    const found = Object.entries(tools).find(
      ([tool]) => name === tool || name === GLASS_MCP_PREFIX + tool,
    )

    if (found === undefined) throw new Error(`The demo can't run the tool ${name}`)

    return found[1]()
  }

  const takeTurn = Effect.fnUntraced(function* (
    member: Member,
    { message, images = [], context = null }: Said,
    record: Effect.Effect<void, unknown> = Effect.void,
  ) {
    const { thread, asks, session, mandate } = member
    let turnId = ""

    yield* transcripts.startIfIdle(
      thread.id,
      { message, images, context, feedback: [] },
      (started) => {
        turnId = started

        return record.pipe(Effect.orDie)
      },
    )
    yield* transcripts.advance(thread.id, turnId, {
      type: "handOver",
      ranOn: { harness: thread.harness, model: thread.model },
    })

    const told = promptText(prompt(message, [], { threadId: thread.id, context, mandate }))
    asks.push({ role: "user", content: told })
    session.user(yield* DateTime.now, told, images)

    const parts: Array<TurnPart> = []

    while (true) {
      yield* passes

      const deltas = replyOf(member)
      const calls = deltas.flatMap((delta) => ("toolCall" in delta ? [delta.toolCall] : []))
      const thinking = joined(deltas, "thinking")
      const text = joined(deltas, "text")

      if (thinking !== "") parts.push(ThinkingPart.make({ text: thinking }))

      if (text !== "") parts.push(TextPart.make({ text }))

      asks.push({ role: "assistant", content: text })
      session.assistant(yield* DateTime.now, [
        ...(thinking === "" ? [] : [{ type: "thinking" as const, thinking }]),
        ...(text === "" ? [] : [{ type: "text" as const, text }]),
        ...calls.map((call) => ({
          type: "toolCall" as const,
          ...Struct.pick(call, ["id", "name", "arguments"]),
        })),
      ])

      for (const call of calls) {
        yield* passes

        const output = yield* runTool(member, call)

        parts.push({
          ...runningToolCall(call.id, call.name, call.arguments, null),
          output: toolOutput(output),
          status: "done",
        })
        asks.push({ role: "tool", tool_call_id: call.id, content: output })
        session.toolResult(yield* DateTime.now, call.id, call.name, output)
      }

      if (calls.length > 0) continue

      const at = yield* DateTime.now

      yield* transcripts.save(thread.id, [
        ...parts.map((part, index) => PartSet.make({ turnId, index, part })),
        TurnEnded.make({ turnId, ended: { at, ending: TurnDone.make({}) } }),
      ])
      yield* passes

      return { at, text, parts }
    }
  })

  const saveThread = (
    thread: Thread,
    folder: string,
    columns: Readonly<Record<string, string | number | null>>,
  ) =>
    sql`INSERT INTO thread ${sql.insert({
      ...Struct.pick(thread, ["id", "name", "harness", "model", "effort", "branch"]),
      ...repositoryColumns(thread.checkout?.repository ?? null),
      base_branch: thread.checkout?.baseBranch ?? null,
      permission_mode: thread.permissionMode,
      folder,
      created_at: DateTime.formatIso(thread.createdAt),
      kept_going_at: DateTime.formatIso(thread.createdAt),
      started_by: thread.startedBy,
      branch_naming: encodeBranchNaming(Named.make({})),
      visited_branches: JSON.stringify(thread.branch === null ? [] : [thread.branch]),
      ...columns,
    })}`

  const createThread = Effect.fnUntraced(function* (
    {
      name,
      about,
      harness = "pi",
      permissionMode = null,
      look = null,
    }: {
      readonly name: string
      readonly about: string
      readonly harness?: AgentHarness | undefined
      readonly permissionMode?: PermissionMode | null
      readonly look?: DemoLead["lead"] | null
    },
    lead: Led | null,
    mandate: LeadMandate | null = null,
  ) {
    const id = newId(about)
    const branch = demoBranch(name)
    const createdAt = yield* DateTime.now

    const folder = join(
      dataDirectory,
      "worktrees",
      demoRepository.owner,
      demoRepository.repo,
      "agent",
      id.slice(0, 8),
    )

    addDemoWorktree(checkout, folder, branch)

    const thread = new Thread({
      id,
      name,
      place: localPlace,
      checkout: { repository: demoRepository, baseBranch: "main" },
      branch,
      harness,
      model: null,
      effort: null,
      permissionMode: startingPermissionMode(localPlace, harness, permissionMode),
      localSkills: false,
      createdAt,
      sandbox: null,
      lead: look,
      startedBy: lead?.member.thread.id ?? null,
    })

    yield* saveThread(thread, folder, {})
    yield* activityLog.record(
      ThreadStarted.make({
        threadId: id,
        name,
        repository: workplaceOf(thread),
        machine: localPlace._tag,
        harness,
        message: about,
      }),
    )

    const session = demoPiSession(id, folder, createdAt)

    return { thread, folder, asks: [], session, tools: [], lead, mandate } satisfies Member
  })

  const saveSession = ({ thread, folder, session }: Member) => {
    if (thread.harness === "pi")
      session.save(join(piSessions, thread.forReview ? "glass-reviews" : piSessionsOf(folder)))
  }

  const followBranch = ({ thread, folder }: Member) => {
    const branch = demoBranchIn(folder)

    return branch === thread.branch
      ? Effect.void
      : sql`
          UPDATE thread SET ${sql.update({
            branch,
            visited_branches: JSON.stringify([branch, thread.branch]),
          })} WHERE id = ${thread.id}
        `
  }

  const converse = Effect.fnUntraced(function* (
    member: Member,
    first: Said,
    followUps: ReadonlyArray<string> = [],
  ) {
    let last = yield* takeTurn(member, first)

    for (const message of followUps) last = yield* takeTurn(member, { message })

    yield* followBranch(member)
    saveSession(member)

    return last
  })

  const leadsById = new Map<string, Led>()

  const startWork = (
    { name, message, harness }: Asked,
    by: Member,
  ): Effect.Effect<Thread, unknown> =>
    Effect.gen(function* () {
      const lead = leadsById.get(by.thread.id)

      if (lead === undefined) throw new Error(`${by.thread.name} isn't a Lead`)

      const member = yield* createThread(
        { name, about: message, harness, permissionMode: by.thread.permissionMode },
        lead,
      )

      const { thread } = member
      const { id: threadId, createdAt } = thread
      const startedBy = by.thread.id

      yield* sql`INSERT INTO started_thread ${sql.insert({
        started_by: startedBy,
        thread_id: threadId,
        asked_with: lead.brief,
        started_at: DateTime.formatIso(createdAt),
      })}`
      yield* subscriptions.follow(startedBy, {
        subject: ThreadSubject.make({ threadId }),
        kinds: leadThreadKinds,
        note: lead.brief,
        since: createdAt,
      })

      const { at, text, parts } = yield* converse(member, {
        message,
        context: StartedByLead.make({ lead: by.thread.name, rules: lead.rules }),
      })

      const plans = parts.some(
        (part) => Predicate.isTagged(part, "ToolCall") && part.name === "present_plan",
      )

      const pullRequest = showcase.ready.find((ready) => ready.thread.name === name)?.pullRequest

      yield* eventLog.record("glass", [
        {
          subject: threadId,
          once: `ended:${threadId}:${DateTime.formatIso(at)}`,
          event: ThreadFinishedEvent.make({
            threadId,
            name,
            endedAt: at,
            lastMessage: text,
            ...(plans && { planFor: startedBy }),
            ...(pullRequest && {
              openPullRequests: [
                {
                  head: pullRequest.head.sha,
                  pullRequest: new PullRequestRef(pullRequest),
                  checks: "passing" as const,
                },
              ],
            }),
          }),
        },
      ])

      return thread
    })

  const seedLead = Effect.fnUntraced(function* ({
    name,
    lead: look,
    mandate,
    rules,
    script,
  }: DemoLead) {
    const member = yield* createThread({ name, about: name, look }, null, { name, mandate })
    const { id, createdAt } = member.thread
    leadsById.set(id, { member, rules, brief: script.opening })

    yield* sql`INSERT INTO lead ${sql.insert({ thread_id: id, ...look })}`
    yield* notes.start(id, createdAt)
    yield* notes.write(id, { name: MANDATE_NOTE, text: mandate, version: 1, writer: null })
    yield* notes.write(id, { name: RULES_NOTE, text: rules, version: 1, writer: null })

    yield* converse(member, { message: script.opening }, script.followUps)

    const pending = yield* pendingOf(
      eventLog,
      yield* subscriptions.states(id),
      yield* transcripts.lastMessageTurn(id),
      false,
    )

    const told = pending.filter(isTelling)

    yield* takeTurn(
      member,
      { message: "", context: Update.make({ subscriptions: told.map(updated) }) },
      subscriptions.deliver(deliveredOf(pending)),
    )

    for (const { standing } of told)
      for (const { event } of standing.events)
        if (Predicate.isTagged(event, "ThreadFinished"))
          yield* transcripts.markSeen(event.threadId, event.endedAt)

    saveSession(member)
  })

  const seedAlone = ({ name, message, harness, images = [], followUps }: Asked) =>
    createThread(
      {
        name,
        about: message,
        harness,
        permissionMode: harness === "claude-code" ? "default" : null,
      },
      null,
    ).pipe(Effect.flatMap((member) => converse(member, { message, images }, followUps)))

  const [queued] = yield* github.queuedPullRequests([reviewed])

  if (!queued) return yield* Effect.die(new Error("The demo's GitHub has no PR to review"))

  const { revision } = queued
  const material = yield* github.reviewInput(reviewed, revision)

  const seedReview = Effect.gen(function* () {
    const createdAt = yield* DateTime.now
    const id = newId(referenceKey(reviewed))
    const folder = join(dataDirectory, "agent-review-checkouts", id)

    const thread = new Thread({
      id,
      name: `Agent review of ${referenceKey(reviewed)}`,
      place: localPlace,
      checkout: { repository: new FollowedRepository(reviewed), baseBranch: revision.base },
      branch: null,
      harness: "pi",
      model: FAKE_PI_MODEL,
      effort: null,
      permissionMode: null,
      localSkills: false,
      createdAt,
      sandbox: null,
      forReview: true,
    })

    yield* sql`INSERT INTO queued_pull_request ${sql.insert({
      node_id: queued.id,
      queued_at: DateTime.formatIso(createdAt),
      summary: columnsOf.summary(queued.summary),
      state: queued.state,
      ...Struct.pick(revision, ["base", "head"]),
    })}`

    yield* saveThread(
      thread,
      folder,
      reviewColumns(
        {
          instructions: agentReviewInstructions(reviewPrompt),
          diffLines: {
            old: diffLinesOn(material.files, "old"),
            new: diffLinesOn(material.files, "new"),
          },
        },
        { pullRequest: reviewed, revision },
      ),
    )

    const member: Member = {
      thread,
      folder,
      asks: [],
      session: demoPiSession(id, folder, createdAt),
      tools: [SUBMIT_REVIEW_TOOL],
      lead: null,
      mandate: null,
    }

    const { at, parts } = yield* takeTurn(member, {
      message: agentReviewPrompt(material, revision),
      context: AgentReviewTurn.make({}),
    })

    saveSession(member)

    const answer = parts
      .flatMap((part) => (Predicate.isTagged(part, "ToolCall") ? [acceptedReviewOf(part)] : []))
      .find(Predicate.isNotNull)

    if (answer === undefined) throw new Error("The demo's Agent review was not handed in")

    const { hotspots, lowAttention } = fitToDiff(answer, material.files)
    const pullRequest = Struct.pick(reviewed, ["owner", "repo", "number"])

    yield* sql`INSERT INTO agent_reviews ${sql.insert({
      ...pullRequest,
      ...Struct.pick(revision, ["base", "head"]),
      written_at: DateTime.formatIso(at),
      markdown: answer.markdown,
      hotspots: columnsOf.hotspots(hotspots),
      low_attention: columnsOf.lowAttention(lowAttention),
      thread_id: id,
    })}`
    yield* sql`INSERT INTO pull_request_job ${sql.insert({
      kind: "agent-review",
      ...pullRequest,
      status: "finished",
    })}`
  })

  const linkCheckout = sql`INSERT INTO local_checkout ${sql.insert({
    repository_key: repositoryKey(demoRepository),
    owner: demoRepository.owner,
    repo: demoRepository.repo,
    path: checkout,
    remote: "origin",
    git: 1,
  })}`

  const now = DateTime.toEpochMillis(yield* DateTime.now)
  const minutesAgo = (minutes: number) => TestClock.setTime(now - minutes * 60_000)

  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        for (const [index, asked] of history.entries()) {
          yield* minutesAgo((history.length - index) * HISTORY_SPACING_MINUTES)
          yield* seedAlone(asked)
        }

        yield* minutesAgo(RECENT_MINUTES)
        yield* linkCheckout
        yield* seedDemoToDos
        yield* seedReview
        yield* Effect.forEach(leads, seedLead, { concurrency: 1, discard: true })
        yield* Effect.forEach(standalone, seedAlone, { concurrency: 1, discard: true })
      }),
    )
    .pipe(Effect.provide(TestClock.layer()), Effect.withTracer(Tracer.nativeTracer))
})
