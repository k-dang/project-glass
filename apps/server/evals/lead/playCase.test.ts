import { it } from "@effect/vitest"
import {
  applyTranscriptUpdate,
  emptyTranscript,
  FollowedRepository,
  listValues,
  localPlace,
  type Thread,
  threadLists,
  type Transcript,
  type Turn,
} from "@glass/contracts"
import { Effect, Layer, Predicate, Schema, Stream } from "effect"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { vi } from "vite-plus/test"
import { AgentRunners } from "../../src/agentRunners"
import { placeholderBranch } from "../../src/ThreadNames"
import { startFakeGitHub } from "../../test/fakeGitHub"
import { VIEWER } from "../../test/fakePullRequest"
import { removeFolder, removeGlassHome } from "../../test/glassHome"
import { restartableBackend } from "../../test/harness"
import { pinnedClaude } from "../../test/pinnedClaude"
import { claudeLoginEnvironment } from "../../test/recordClaudeLogin"
import { cases } from "./cases.ts"
import type { CheckState, Evidence, LeadTurn, Play, Step, ThreadSeen, Worker } from "./model.ts"
import { oracleFor } from "./oracles.ts"
import { git } from "./git.ts"
import { copyGh, pullRequestFiles, repository, seedRepository } from "./repository.ts"
import { readLines, servedOf, traceOf } from "./sdkLog.ts"

const given = (name: string) => {
  const value = process.env[name]

  if (value === undefined) throw new Error(`Set ${name}`)

  return value
}

const id = given("LEAD_EVAL_CASE")

const live = given("LEAD_EVAL_LIVE") === "claude"

const folderFor = (prefix: string, remove: (folder: string) => Promise<void>) =>
  Effect.acquireRelease(
    Effect.sync(() => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))),
    (folder) => Effect.promise(() => remove(folder)),
  )

const checkRuns = {
  pass: { status: "COMPLETED", conclusion: "SUCCESS" },
  fail: { status: "COMPLETED", conclusion: "FAILURE" },
  pending: { status: "IN_PROGRESS" },
} as const

const seededChecks = (state: CheckState) => ({
  checks: ({ pass: "SUCCESS", fail: "FAILURE", pending: "PENDING" } as const)[state],
  checkContexts: [{ kind: "CheckRun" as const, name: "test", workflow: "CI", ...checkRuns[state] }],
  mergeStateStatus: state === "pass" ? ("CLEAN" as const) : ("UNSTABLE" as const),
})

const plannedNames = (workers: ReadonlyArray<Worker>) =>
  Layer.succeed(
    AgentRunners,
    AgentRunners.of({
      select: () =>
        Effect.succeed({
          run: ({ prompt, answer }) => {
            const request = prompt.replace(/^Request:\n/, "")
            const planned = workers.find(({ task }) => task === request)?.name
            const words = request.replace(/^Issue \d+\W*/, "").split(/\s+/)
            const title = planned ?? words.slice(0, 5).join(" ")
            const branch = `feat/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`

            return Schema.decodeUnknownEffect(answer)({ title, branch }).pipe(Effect.orDie)
          },
        }),
    }),
  )

const when = <A, E>(stream: Stream.Stream<A, E>, arrived: (value: A) => boolean) =>
  stream.pipe(
    Stream.filter(arrived),
    // oxlint-disable-next-line landmines-testing/no-unbounded-waits -- A real Lead's Turn takes minutes, and the runner stops a play that hangs.
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.orDie,
  )

const ended =
  (count: number) =>
  ({ turns }: Transcript) =>
    turns.length >= count && turns.slice(0, count).every((turn) => turn.ended !== null)

const textParts = (turn: Turn) =>
  turn.parts.flatMap((part) =>
    Predicate.isTagged(part, "Text") && part.text.trim() !== "" ? [part.text] : [],
  )

const leadTurn = (turn: Turn): LeadTurn => ({
  prompt: turn.message,
  ending: turn.ended?.ending._tag ?? "none",
  texts: textParts(turn),
  calls: turn.parts.flatMap((part) =>
    Predicate.isTagged(part, "ToolCall")
      ? [
          {
            name: part.name,
            input: JSON.parse(part.input),
            output: part.output ?? "",
            status: part.status,
          },
        ]
      : [],
  ),
})

const threadSeen = (
  thread: Thread,
  { turns, queued }: Transcript,
  worker: Worker | undefined,
): ThreadSeen => {
  const question = turns
    .flatMap(({ parts }) => parts)
    .find((part) => Predicate.isTagged(part, "Question") && part.status === "answered")

  return {
    id: thread.id,
    name: thread.name,
    issue: thread.issue,
    baseBranch: thread.baseBranch,
    isNew: worker === undefined,
    task: turns[0]?.message ?? "",
    received: [
      ...turns.slice(worker?.turns.length ?? 1).map(({ message }) => message),
      ...turns.flatMap(({ parts }) =>
        parts.flatMap((part) => (Predicate.isTagged(part, "Steer") ? [part.message] : [])),
      ),
      ...queued.map(({ message }) => message),
    ],
    lastEnding: turns.at(-1)?.ended?.ending._tag ?? null,
    answer: Predicate.isTagged(question, "Question")
      ? {
          by: question.answeredBy ?? null,
          text: (question.answers ?? [])
            .flatMap(({ chosen, text }) => [...chosen, text ?? ""])
            .join(" "),
        }
      : null,
  }
}

const noteSteps = (notes: Readonly<Record<string, string>>): ReadonlyArray<Step> =>
  Object.entries(notes).map(([name, text]) => ({
    glass: "write_note",
    input: { name, text, version: name === "Mandate" || name === "Rules" ? 1 : null },
  }))

const changedIn = (folder: string, main: string) =>
  [
    ...git(folder, "status", "--porcelain", "--untracked-files=all")
      .split("\n")
      .map((line) => line.slice(3)),
    ...git(folder, "diff", "--name-only", main, "HEAD").split("\n"),
  ].filter((path) => path !== "" && !path.startsWith("node_modules/"))

it.live(`plays ${id}`, () =>
  Effect.gen(function* () {
    const found = cases.find((known) => known.id === id)

    if (found === undefined) throw new Error(`There is no case ${id}`)

    const { setup, trigger } = found
    const home = yield* folderFor("home-", removeGlassHome)
    const projects = yield* folderFor("code-", removeFolder)
    const stage = yield* folderFor("stage-", removeFolder)
    const seeded = seedRepository(projects, setup.repository, setup.pullRequests)
    const github = yield* startFakeGitHub()

    const atCommit = (baseSha: string, head: string) => {
      const files = pullRequestFiles(seeded.work, baseSha, head)

      return {
        base: { sha: baseSha, files: files.base },
        head: { sha: head, files: files.head },
        changedFiles: files.changed,
      }
    }

    // WARNING: Glass passes over a merged PR that is older than its Thread.
    const afterItsThread = new Date(Date.now() + 60_000).toISOString()

    const pullRequests = seeded.pullRequests.map((planned) => {
      const { number, title, body, branch, shas, baseSha, checks = "pass" } = planned

      const fake = github.seedPullRequest({
        ...repository,
        ...atCommit(baseSha, shas[(planned.seen ?? shas.length) - 1] ?? ""),
        ...seededChecks(checks),
        number,
        title,
        body,
        author: VIEWER.login,
        headBranch: branch,
        createdAt: afterItsThread,
      })

      return { planned, fake, checks }
    })

    const pullRequestNumbered = (number: number) => {
      const known = pullRequests.find(({ planned }) => planned.number === number)

      if (known === undefined) throw new Error(`${id} has no #${number}`)

      return known
    }

    const commands = join(stage, "bin")
    mkdirSync(commands)
    copyGh(commands)

    const tellGh = () =>
      writeFileSync(
        join(commands, "github.json"),
        JSON.stringify({
          origin: seeded.origin,
          pullRequests: pullRequests.map(({ planned, fake, checks }) => ({
            number: planned.number,
            title: planned.title,
            body: planned.body,
            branch: planned.branch,
            base: fake.base.sha,
            head: fake.head.sha,
            state: fake.state,
            createdAt: fake.createdAt,
            updatedAt: fake.updatedAt,
            checks: [{ name: "test", state: checks }],
          })),
        }),
      )

    tellGh()

    const revisions = () =>
      Object.fromEntries(
        pullRequests.map(({ fake }) => [
          String(fake.number),
          { base: fake.base.sha, head: fake.head.sha, state: fake.state },
        ]),
      )

    const { mandate = "", mandateByUser, rules = "", others = {} } = setup.notes ?? {}

    const byLead = Object.fromEntries(
      Object.entries({ Mandate: mandate, Rules: rules, ...others }).filter(
        ([, text]) => text !== "",
      ),
    )

    const keepsNotes = Object.keys(byLead).length > 0
    const [opening = [], ...rest] = setup.lead ?? []
    const asked = setup.asked ?? (keepsNotes ? "Please set up your Notes as we agreed" : undefined)

    const play: Play = {
      lead: asked === undefined ? [] : [[...noteSteps(byLead), ...opening], ...rest],
      workers: setup.workers ?? [],
      commits: Object.fromEntries(
        seeded.pullRequests.map(({ number, branch, shas }) => [number, { branch, shas }]),
      ),
      revisions: revisions(),
      summary: setup.summary ?? null,
      instructions: readFileSync(given("LEAD_EVAL_INSTRUCTIONS"), "utf8").trim(),
      live: live ? "claude" : oracleFor(id),
    }

    writeFileSync(join(stage, "play.json"), JSON.stringify(play))
    vi.stubEnv("GLASS_EVAL_FOLDER", stage)
    vi.stubEnv("GLASS_EVAL_CLAUDE", pinnedClaude())

    const path = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH"
    vi.stubEnv(path, `${commands}${delimiter}${process.env[path] ?? ""}`)

    if (live)
      for (const [name, value] of Object.entries(claudeLoginEnvironment(home)))
        vi.stubEnv(name, value)

    const { client } = yield* restartableBackend(
      {
        GH_TOKEN: VIEWER.token,
        GLASS_GITHUB_API_URL: github.url,
        GLASS_AGENT_HOST_BUNDLE: given("LEAD_EVAL_HOST"),
      },
      home,
      { agentRunners: plannedNames(play.workers) },
    )

    const transcriptOf = (threadId: string, arrived: (transcript: Transcript) => boolean) =>
      when(
        client
          .WatchTranscript({ threadId })
          .pipe(Stream.scan(() => emptyTranscript, applyTranscriptUpdate)),
        arrived,
      )

    const listThreads = when(client.WatchThreads().pipe(threadLists), () => true)

    yield* client.FollowRepository({ input: `${repository.owner}/${repository.repo}` })
    yield* client.LinkLocalCheckout({ path: seeded.checkout })

    const lead = yield* client.CreateLead({
      repository: new FollowedRepository(repository),
      baseBranch: "main",
      harness: "claude-code",
      model: given("LEAD_EVAL_MODEL"),
      effort: "high",
      permissionMode: "bypassPermissions",
      place: localPlace,
      skillPacks: [],
      localSkills: false,
      name: "Greeter",
      mark: "compass",
    })

    if (mandateByUser !== undefined)
      yield* client.WriteNote({
        threadId: lead.id,
        name: "Mandate",
        text: mandateByUser,
        version: 1,
      })

    const send = (threadId: string, message: string) =>
      client.SendMessage({ threadId, message, images: [], feedback: [] })

    if (asked !== undefined) {
      yield* send(lead.id, asked)
      yield* transcriptOf(lead.id, ended(play.lead.length))
    }

    const threadNamed = (wanted: string) =>
      when(client.WatchThreads().pipe(threadLists), (threads) =>
        threads.some(({ name }) => name === wanted),
      ).pipe(Effect.map((threads) => threads.find(({ name }) => name === wanted)?.id ?? ""))

    for (const worker of play.workers)
      if (
        worker.turns.at(-1)?.some((step) => "keepWorking" in step) &&
        !("update" in trigger && trigger.update === "from a Thread")
      )
        yield* transcriptOf(
          yield* threadNamed(worker.name),
          ({ turns }) =>
            turns.length === worker.turns.length && (turns.at(-1)?.parts.length ?? 0) > 1,
        )

    if ("messages" in trigger) {
      for (const [index, message] of trigger.messages.entries()) {
        yield* send(lead.id, message)
        yield* transcriptOf(lead.id, ended(play.lead.length + index + 1))
      }
    } else {
      if ("number" in trigger) yield* client.ListPullRequests()

      if (trigger.update === "commit pushed") {
        const { planned, fake } = pullRequestNumbered(trigger.number)
        const head = planned.shas.at(-1) ?? ""
        git(seeded.work, "push", "--quiet", "origin", `${head}:refs/heads/${planned.branch}`)
        fake.push(atCommit(planned.baseSha, head))
      }

      if (trigger.update === "merged") {
        const { fake } = pullRequestNumbered(trigger.number)
        git(seeded.work, "push", "--quiet", "origin", `${fake.head.sha}:refs/heads/main`)
        fake.edit({ state: "MERGED" })
      }

      if (trigger.update === "user messaged Thread") {
        yield* send(yield* threadNamed(trigger.thread), trigger.message)
      }

      tellGh()

      if ("number" in trigger) yield* client.ListPullRequests()

      yield* transcriptOf(lead.id, ended(play.lead.length + 1))
    }

    const played = "messages" in trigger ? trigger.messages.length : 1
    const { turns } = yield* transcriptOf(lead.id, ended(play.lead.length + played))
    const graded = turns.slice(play.lead.length, play.lead.length + played)
    const problems = readLines(join(stage, "problems.jsonl"))

    if (problems.length > 0) throw new Error(problems.join("\n"))

    for (const { ended: end } of graded)
      if (!Predicate.isTagged(end?.ending, "Done"))
        throw new Error(`The Lead's Turn didn't finish: ${JSON.stringify(end)}`)

    const threads = yield* Effect.forEach(
      (yield* listThreads).filter((thread) => thread.id !== lead.id),
      (thread) =>
        transcriptOf(thread.id, (transcript) => transcript.turns.length > 0).pipe(
          Effect.map((transcript) =>
            threadSeen(
              thread,
              transcript,
              play.workers.find(({ task }) => task === transcript.turns[0]?.message),
            ),
          ),
        ),
      { concurrency: 4 },
    )

    const issues = (yield* when(client.WatchIssues().pipe(listValues), () => true))
      .map(({ number, title, description, standing }) => ({
        number,
        title,
        description,
        standing,
      }))
      .toSorted((a, b) => a.number - b.number)

    const filedBefore = play.lead.flat().filter((step) => "file" in step).length
    const notes = yield* when(client.WatchNotes({ threadId: lead.id }), () => true)

    const leadFolder = join(
      home,
      ".project-glass",
      "worktrees",
      repository.owner,
      repository.repo,
      placeholderBranch(lead.id),
    )

    const messages = readLines(join(stage, "sdk.jsonl"))
    const served = servedOf(messages)

    if (live && served.model !== given("LEAD_EVAL_MODEL"))
      throw new Error(`The Lead ran on ${served.model}`)

    const evidence: Evidence = {
      turns: graded.map(leadTurn),
      issuesBefore: issues.filter(({ number }) => number <= filedBefore),
      issues,
      threads,
      notesBefore: {
        Rules: "",
        ...others,
        Mandate: mandateByUser ?? mandate,
        ...(rules === "" ? null : { Rules: rules }),
      },
      notes: Object.fromEntries(notes.map(({ name, text }) => [name, text])),
      edited: [leadFolder, seeded.checkout].flatMap((folder) => changedIn(folder, seeded.main)),
      revisions: revisions(),
      trace: traceOf(play.instructions, readLines(join(stage, "prompts.jsonl")), messages),
      ...served,
    }

    writeFileSync(given("LEAD_EVAL_OUT"), JSON.stringify(evidence, null, 2))
  }),
)
