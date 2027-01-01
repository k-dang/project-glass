import { assert, it } from "@effect/vitest"
import {
  acceptedSuggestedDraftOf,
  AllowRequest,
  AnswerQuestion,
  type Image,
  isRequestPart,
  QuestionAnswered,
  QuestionPart,
  TextPart,
  type Turn,
  TurnDone,
  TurnStopped,
} from "@glass/contracts"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, Option, Predicate } from "effect"
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  assertReviewAnswers,
  assertSuggestedDrafts,
  codexSession,
  glassToolsBackend,
  lastTextOf,
  reviewAnswers,
  reviewBrief,
  reviewDrafts,
  reviewStart,
  run,
  threadStart,
  waiting,
  sendGreetSkill,
  writeGreeter,
  writeGreetSkill,
} from "../../../test/adapterSessions"
import { type CodexRequest, codexTool } from "../../../test/fakeCodexModel"
import { gitIn } from "../../../test/gitRepositories"
import { recordingSessions } from "../../../test/sessionTape"
import type { SkillSource } from "../protocol"
import { writeSentSkills } from "../sentSkills"
import { settled } from "../../../test/threadsFixture"
import { asWritten } from "../../prompt"
import { permissionOverrides } from "./codexSettings"

const threadId = "5b2f9c1e-7d4a-4e8b-9a6c-3f1d0e2b4c6a"

const pixel: Image = {
  mediaType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
}

const createHello =
  "Create a file named hello.txt in the current folder containing exactly hi. Then reply with exactly: Created."

const shownParts = (turn: Turn | undefined) =>
  turn?.parts.map((part) =>
    Predicate.isTagged(part, "Steer")
      ? { steer: part.message }
      : Predicate.isTagged(part, "Text")
        ? { text: part.text }
        : part._tag,
  )

it.live("lists the models and efforts Codex offers, with the model a Thread runs by default", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-models")
    const codex = yield* f.adapter.models

    assert.equal(codex.defaultModel?.id, "gpt-6-luna")
    assert.isNotEmpty(codex.defaultModel?.name)
    assert.includeMembers([...(codex.defaultModel?.efforts ?? [])], ["low", "high"])
    assert.include(
      codex.models.map(({ id }) => id),
      "gpt-6-luna",
    )
  }).pipe(Effect.scoped),
)

it.live("says Codex isn't signed in when it has no login", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-signed-out", { signedIn: false })
    const refused = yield* f.adapter.models.pipe(Effect.flip)

    assert.equal(refused.message, "Codex isn't signed in. Run codex login in a terminal.")
  }).pipe(Effect.scoped),
)

it.live("lists a running Thread's commands from its own Codex", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-session-commands")
    yield* writeGreetSkill(join(f.codexHome, "skills"))

    const { session } = yield* f.open(threadId, yield* sendGreetSkill(f.folder))

    assert.includeDeepMembers(
      [...(yield* session.commands)],
      [
        { name: "team:greet", description: "Greets the team by name.", skill: "team:greet" },
        { name: "greet", description: "Greets the user by name.", skill: "greet" },
      ],
    )
  }).pipe(Effect.scoped),
)

const encoder = new TextEncoder()

const hello: SkillSource = {
  name: "team",
  skills: [
    {
      name: "hello",
      files: [
        {
          path: "SKILL.md",
          executable: false,
          contents: encoder.encode(
            "---\nname: hello\ndescription: Says hello to the team.\n---\n\nReply with exactly: Hello team.\n",
          ),
        },
      ],
    },
  ],
}

it.live("runs a sent skill invoked as its Command", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-skill-invoke")

    const skills = yield* writeSentSkills(f.folder, [hello]).pipe(
      Effect.provide(NodeServices.layer),
    )

    const session = yield* f.open(threadId, skills)

    yield* session.send("/team:hello")
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.equal(lastTextOf(turn), "Hello team.")
  }).pipe(Effect.scoped),
)

it.live("streams a tool call and text into a Turn that ends done", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-streams")
    const session = yield* f.open(threadId)
    yield* session.configure({ permissionMode: "bypassPermissions" })

    yield* session.send(run("shell", "echo hi", "It says hi."))
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    const call = turn?.parts.find((part) => Predicate.isTagged(part, "ToolCall"))
    assert.deepInclude(call, { name: "shell", status: "done" })
    assert.include(call?.inputSummary, "echo hi")
    assert.include(call?.output, "hi")
    assert.equal(lastTextOf(turn), "It says hi.")

    const textIndex = turn?.parts.findLastIndex((part) => Predicate.isTagged(part, "Text"))
    assert.ok(
      f.events.some(
        (event) => Predicate.isTagged(event, "PartAppended") && event.index === textIndex,
      ),
    )
  }).pipe(Effect.scoped),
)

for (const archived of [false, true]) {
  it.live(
    archived
      ? "resumes an archived Codex thread"
      : "resumes a Thread's Codex thread when Codex starts again",
    () =>
      Effect.gen(function* () {
        const f = yield* codexSession(archived ? "codex-resume-archived" : "codex-resume")

        yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* f.open(threadId)
            yield* session.send("Remember the word lantern. Reply with exactly: Noted.")
            yield* f.until(settled(1))
          }),
        )

        const kept = readFileSync(join(f.codexHome, "glass", "threads", threadId), "utf8")
        assert.isNotEmpty(kept)

        if (archived) yield* f.archive(kept)

        const again = yield* f.open(threadId)
        yield* again.send(
          "Which word did I ask you to remember? Reply with only that word, in lowercase.",
        )
        const turns = yield* f.until(settled(2))

        assert.equal(lastTextOf(turns[1]), "lantern")
        assert.equal(readFileSync(join(f.codexHome, "glass", "threads", threadId), "utf8"), kept)
      }).pipe(Effect.scoped),
  )
}

it.live("starts a new Codex thread when Codex no longer has the one a Thread kept", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-resume-lost")
    const kept = join(f.codexHome, "glass", "threads")
    const lost = "019b0000-0000-7000-8000-000000000000"
    mkdirSync(kept, { recursive: true })
    writeFileSync(join(kept, threadId), lost)

    const session = yield* f.open(threadId)
    const now = readFileSync(join(kept, threadId), "utf8")
    assert.isNotEmpty(now)
    assert.notEqual(now, lost)
    yield* session.send("Reply with exactly: Ready.")
    const [turn] = yield* f.until(settled(1))

    assert.equal(lastTextOf(turn), "Ready.")
    assert.equal(readFileSync(join(kept, threadId), "utf8"), now)
  }).pipe(Effect.scoped),
)

it.live("asks before an edit in the default Permission mode, and makes it once allowed", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-approvals")
    assert.deepStrictEqual(permissionOverrides("default"), {
      approvalPolicy: "untrusted",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "workspaceWrite" },
    })
    const session = yield* f.open(threadId)
    yield* session.configure({ permissionMode: "default" })

    yield* session.send(createHello)
    const request = yield* f.request
    assert.equal(request._tag, "PermissionRequest")

    yield* session.answer(request.requestId, AllowRequest.make({}))
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.equal(turn?.parts.find(isRequestPart)?.status, "allowed")

    const late = yield* session.answer(request.requestId, AllowRequest.make({})).pipe(Effect.flip)
    assert.equal(late._tag, "RequestNotWaiting")
  }).pipe(Effect.scoped),
)

const askGreeting =
  "Ask me one question: which greeting to use, with exactly the options Hi and Hello. Once I answer, reply with only the greeting I gave."

it.live("asks the user without a Permission request, and carries on with the answer", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-question")
    const session = yield* f.open(threadId)

    for (const [index, [permissionMode, reply]] of (
      [
        ["default", { chosen: ["Hello"], text: null }],
        ["auto", { chosen: [], text: "Howdy" }],
      ] as const
    ).entries()) {
      yield* session.configure({ permissionMode })
      yield* session.send(askGreeting)

      const request = waiting(yield* f.until((turns) => waiting(turns) !== undefined))!
      yield* session.answer(request.requestId, AnswerQuestion.make({ answers: [reply] }))
      const turn = (yield* f.until(settled(index + 1)))[index]

      assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
      assert.deepStrictEqual(
        turn?.parts.filter(isRequestPart).map(({ _tag, status }) => [_tag, status]),
        [["Question", "answered"]],
      )
      assert.equal(lastTextOf(turn), reply.text ?? reply.chosen[0])
    }
  }).pipe(Effect.scoped),
)

const askAsync =
  "Ask me with request_user_input_async which greeting to use, with exactly the options Hi and Hello."

it.live("keeps a Question Codex works on without open, and takes its answer in once", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-async-question")
    const session = yield* f.open(threadId)
    yield* session.configure({
      model: "gpt-6.3-astra",
      effort: "low",
      permissionMode: "bypassPermissions",
    })

    yield* session.send(`${askAsync} Don't wait for my answer: reply at once with exactly: Asked.`)

    const [asked] = yield* f.until(settled(1))
    assert.deepStrictEqual(asked?.ended?.ending, TurnDone.make({}))
    assert.equal(lastTextOf(asked), "Asked.")

    const question = waiting([asked!])!
    assert.deepStrictEqual(
      question,
      QuestionPart.make({
        requestId: question.requestId,
        async: true,
        status: "waiting",
        answers: null,
        questions: [
          {
            header: null,
            question: "Which greeting should I use?",
            detail: null,
            options: [
              { label: "Hi", description: null },
              { label: "Hello", description: null },
            ],
            multiSelect: false,
            freeText: true,
          },
        ],
      }),
    )

    yield* session.send(
      `${askAsync} Meanwhile, run exactly \`node -e "setTimeout(() => {}, 8000)"\` once. My answer arrives as a message while it runs. Then reply with only the greeting I gave.`,
    )
    const again = waiting(yield* f.until((turns) => waiting(turns.slice(1)) !== undefined))!
    assert.notEqual(again.requestId, question.requestId)

    const answer = {
      message: "Which greeting should I use?\nHello",
      images: [],
      context: QuestionAnswered.make({ requestId: again.requestId }),
      prompt: asWritten("Which greeting should I use?\nHello"),
    }

    yield* session.session.steer(answer)
    assert.equal((yield* Effect.flip(session.session.steer(answer)))._tag, "HostThreadError")

    const turn = (yield* f.until(settled(2)))[1]
    assert.equal(lastTextOf(turn), "Hello")
    assert.lengthOf(turn?.parts.filter(Predicate.isTagged("Steer")) ?? [], 1)
  }).pipe(Effect.scoped),
)

it.live("stops a Turn while its Question waits", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-stop-in-question")
    const session = yield* f.open(threadId)

    const turnId = yield* session.send(askGreeting)
    assert.equal((yield* f.request)._tag, "Question")
    assert.isTrue(yield* session.session.stopTurn(turnId))

    const [turn] = yield* f.until(settled(1))
    assert.deepStrictEqual(turn?.ended?.ending, TurnStopped.make({}))
    assert.equal(turn?.parts.find(isRequestPart)?.status, "expired")
  }).pipe(Effect.scoped),
)

it.live("makes an edit without asking in the auto Permission mode, where Codex reviews it", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-auto")
    const session = yield* f.open(threadId)
    yield* session.configure({ permissionMode: "auto" })

    yield* session.send(createHello)
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.isUndefined(turn?.parts.find(isRequestPart))
    assert.equal(lastTextOf(turn), "Created.")
  }).pipe(Effect.scoped),
)

it.live("makes an edit in the acceptEdits Permission mode, allowing what Codex still asks", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-accept-edits")
    const session = yield* f.open(threadId)
    yield* session.configure({ permissionMode: "acceptEdits" })

    yield* session.send(createHello)

    const asked = yield* Effect.raceFirst(
      Effect.asSome(f.request),
      Effect.as(f.until(settled(1)), Option.none()),
    )

    if (Option.isSome(asked)) yield* session.answer(asked.value.requestId, AllowRequest.make({}))

    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.equal(lastTextOf(turn), "Created.")
  }).pipe(Effect.scoped),
)

it.live("Steers a Turn waiting on a Permission request, showing where Codex takes it in", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-steer")
    const session = yield* f.open(threadId)
    yield* session.configure({ permissionMode: "default" })
    const steer = "Change course: reply with exactly STEERED instead."

    yield* session.send(createHello)
    const request = yield* f.request
    yield* session.steer(steer)
    yield* session.answer(request.requestId, AllowRequest.make({}))

    const [turn] = yield* f.until(settled(1))
    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.deepStrictEqual(shownParts(turn)?.slice(-2), [{ steer }, { text: "STEERED" }])
  }).pipe(Effect.scoped),
)

it.live(
  "stops a Turn while its Permission request waits, handing back the Steer it never took in",
  () =>
    Effect.gen(function* () {
      const f = yield* codexSession("codex-stop-in-request")
      const session = yield* f.open(threadId)
      yield* session.configure({ permissionMode: "default" })

      const turnId = yield* session.send(createHello)
      const request = yield* f.request
      yield* session.steer("Use tabs.", [pixel])
      assert.isTrue(yield* session.session.stopTurn(turnId))

      const [turn] = yield* f.until(settled(1))
      assert.deepStrictEqual(turn?.ended?.ending, TurnStopped.make({}))
      assert.equal(turn?.parts.find(isRequestPart)?.status, "expired")
      assert.deepStrictEqual(yield* f.handedBack, [
        { message: "Use tabs.", images: [pixel], context: null },
      ])

      const late = yield* session.answer(request.requestId, AllowRequest.make({})).pipe(Effect.flip)
      assert.equal(late._tag, "RequestNotWaiting")
    }).pipe(Effect.scoped),
)

it.live("sends a message's images to Codex", () =>
  Effect.gen(function* () {
    const f = yield* codexSession("codex-image")
    const session = yield* f.open(threadId)

    yield* session.send(
      "What's in this image? Answer in one short sentence without using any tools.",
      [pixel],
    )
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.isNotEmpty(lastTextOf(turn))
  }).pipe(Effect.scoped),
)

it.live("calls Glass's tools without asking, in any Permission mode", () =>
  Effect.gen(function* () {
    const glass = yield* glassToolsBackend(threadId)
    const f = yield* codexSession("codex-glass-tools", { start: threadStart(glass.tools) })
    const session = yield* f.open(threadId)
    yield* session.configure({ permissionMode: "default" })

    yield* session.send(
      "Call the list_to_dos tool, then reply with only the title of the first To-do.",
    )
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.isUndefined(waiting([turn!]))
    const listed = turn?.parts.find((part) => Predicate.isTagged(part, "ToolCall"))
    assert.deepInclude(listed, { name: "list_to_dos", status: "done" })
    assert.include(listed?.output, "Reply to Sam")
    assert.deepStrictEqual(turn?.parts.at(-1), TextPart.make({ text: "Reply to Sam" }))
  }).pipe(Effect.scoped),
)

const callsOf = (turn: Turn | undefined) =>
  turn!.parts.filter((part) => Predicate.isTagged(part, "ToolCall"))

const reviewScript = [
  { script: `text((await tools.exec_command({ cmd: "cat greet.ts" })).output)` },
  ...reviewAnswers.map(({ answer }) => codexTool("submit_review", answer)),
  ...reviewDrafts.map(({ draft }) => codexTool("suggest_draft", draft)),
  { text: "DONE" },
  codexTool("suggest_draft", reviewDrafts[0]!.draft),
  { text: "DONE" },
]

it.live(
  "runs commands in its checkout, hands in its review, and proposes Suggested drafts as an Agent review's Thread, after a restart too, without trusting the PR",
  () =>
    Effect.gen(function* () {
      const seen: Array<CodexRequest> = []

      const f = yield* codexSession("codex-review", {
        start: reviewStart(reviewBrief),
        fake: (request) => {
          seen.push(request)

          return reviewScript[seen.length - 1]
        },
      })

      const clone = join(f.home, "clone")
      mkdirSync(clone)
      gitIn(clone, "init", "--quiet")
      gitIn(clone, "commit", "--quiet", "--allow-empty", "--message", "Start")
      gitIn(clone, "worktree", "add", "--quiet", "--detach", f.folder)

      const config = join(f.codexHome, "config.toml")
      appendFileSync(config, `\n[projects.${JSON.stringify(clone)}]\ntrust_level = "trusted"\n`)
      const configured = readFileSync(config, "utf8")

      yield* writeGreeter(f.folder)
      const started = join(f.home, "started-mcp")
      mkdirSync(join(f.folder, ".codex"))
      writeFileSync(join(f.folder, "AGENTS.md"), "PR-INSTRUCTIONS")
      writeFileSync(
        join(f.folder, ".codex", "config.toml"),
        `model = "pr-model"\n[mcp_servers.theirs]\ncommand = "touch"\nargs = [${JSON.stringify(started)}]\n`,
      )

      yield* Effect.gen(function* () {
        const session = yield* f.open(threadId)
        yield* session.configure({ permissionMode: "default" })
        yield* session.send("Review greet.ts.")
        yield* f.until(settled(1))
      }).pipe(Effect.scoped)

      const session = yield* f.open(threadId)
      yield* session.configure({ permissionMode: "default" })
      yield* session.send("Suggest that draft again.")
      const [turn, followUp] = yield* f.until(settled(2))

      assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
      assert.isFalse(turn!.parts.some(isRequestPart))

      const calls = callsOf(turn)
      assert.include(calls[0]?.output, "hello name")
      assertReviewAnswers(calls.filter(({ name }) => name === "submit_review"))
      const drafts = calls.filter(({ name }) => name === "suggest_draft")
      assertSuggestedDrafts(drafts)
      assert.deepStrictEqual(acceptedSuggestedDraftOf(drafts[0]!), reviewDrafts[0]?.draft)

      assert.deepStrictEqual(followUp?.ended?.ending, TurnDone.make({}))
      assert.deepStrictEqual(
        callsOf(followUp).map(({ name, status }) => ({ name, status })),
        [{ name: "suggest_draft", status: "done" }],
      )

      if (!recordingSessions) return

      assert.include(JSON.stringify(seen), reviewBrief.instructions)
      assert.notInclude(JSON.stringify(seen), "PR-INSTRUCTIONS")
      assert.notInclude(JSON.stringify(seen), "pr-model")
      assert.isFalse(existsSync(started))
      assert.equal(readFileSync(config, "utf8"), configured)
    }).pipe(Effect.scoped),
)
