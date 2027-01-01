import { assert, it } from "@effect/vitest"
import { type AgentHarness, AnswerQuestion, type Turn } from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { handoffTo, REFUSED_MESSAGE } from "../test/scriptedAdapter"
import {
  createdBy,
  type Fixture,
  glassCall,
  holding,
  leadWithAThread,
  settled,
  thisDevice,
  threadsFixture,
} from "../test/threadsFixture"

const switchTo = (f: Fixture, threadId: string, harness: AgentHarness) =>
  f.client.ChangeThreadModel({ threadId, harness, model: null, effort: null })

const handoffIn = (f: Fixture, turn: Turn | undefined) => {
  const told = join(f.gates, handoffTo(turn?.id ?? ""))

  return existsSync(told) ? readFileSync(told, "utf8") : undefined
}

const sentAndSettled = Effect.fnUntraced(function* (
  f: Fixture,
  threadId: string,
  message: string,
  count: number,
) {
  yield* f.send(threadId, message)

  return (yield* f.transcript(threadId, settled(count))).at(-1)
})

const withoutItsSession = Effect.fnUntraced(function* (f: Fixture, threadId: string) {
  rmSync(join(f.gates, `session-pi-${threadId}`))
  const client = yield* f.restart

  return Effect.fnUntraced(function* (message: string, count: number) {
    yield* client.SendMessage({
      threadId,
      messageId: randomUUID(),
      message,
      images: [],
      feedback: [],
    })

    return (yield* f.transcript(threadId, settled(count), client)).at(-1)
  })
})

it.live("hands another harness the Thread's history, and switching back only what it missed", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("Remember heron")
    yield* f.transcript(id, settled(1))

    const switched = yield* switchTo(f, id, "codex")
    assert.equal(switched.harness, "codex")

    const taken = yield* sentAndSettled(f, id, "Remember otter", 2)
    assert.equal(taken?.ranOn?.harness, "codex")
    assert.include(handoffIn(f, taken), "taking over this Thread from pi")
    assert.include(handoffIn(f, taken), "User: Remember heron")

    assert.isUndefined(handoffIn(f, yield* sentAndSettled(f, id, "Go on", 3)))

    yield* switchTo(f, id, "pi")
    const back = handoffIn(f, yield* sentAndSettled(f, id, "And back", 4))
    assert.include(back, "taking this Thread back from Codex")
    assert.include(back, "User: Remember otter")
    assert.include(back, "User: Go on")
    assert.notInclude(back, "heron")
  }),
)

it.live("leaves a running Turn on its harness, and runs the Queued message on the new one", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("hold:first")
    yield* f.transcript(id, holding)
    yield* switchTo(f, id, "codex")
    yield* f.send(id, "Next")
    yield* f.release("first")

    const [first, next] = yield* f.transcript(id, settled(2))
    assert.equal(first?.ended?.ending._tag, "Done")
    assert.equal(first?.ranOn?.harness, "pi")
    assert.equal(next?.ranOn?.harness, "codex")
    assert.include(handoffIn(f, next), "User: hold:first")
  }),
)

it.live("hands over a long task and a long plan whole", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const task = `Plan this. ${"Step of the task. ".repeat(350)}`.trim()
    const { id } = yield* f.start(task)
    yield* f.transcript(id, settled(1))
    yield* switchTo(f, id, "codex")

    const told = handoffIn(f, yield* sentAndSettled(f, id, "Build it", 2))
    assert.isAbove(task.length, 6_000)
    assert.include(told, `User: ${task}`)
    assert.include(told, `- Reply to: ${task}`)
  }),
)

it.live("hands the history to the same harness when its session is gone, and only then", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("Remember heron")
    yield* f.transcript(id, settled(1))
    assert.isUndefined(handoffIn(f, yield* sentAndSettled(f, id, "Go on", 2)))

    const sent = yield* withoutItsSession(f, id)
    const told = handoffIn(f, yield* sent("Still there?", 3))
    assert.include(told, "Your session starts without this Thread's earlier conversation")
    assert.include(told, "User: Remember heron")
    assert.notInclude(told, "taking over")
    assert.isUndefined(handoffIn(f, yield* sent("Good", 4)))
  }),
)

it.live("hands a lost session's history over again after a command, but not a new Thread's", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("/remember heron")
    yield* f.transcript(id, settled(1))
    assert.isUndefined(handoffIn(f, yield* sentAndSettled(f, id, "Go on", 2)))

    const sent = yield* withoutItsSession(f, id)
    yield* sent("/compact", 3)
    assert.include(handoffIn(f, yield* sent("Still there?", 4)), "User: /remember heron")
    assert.isUndefined(handoffIn(f, yield* sent("Good", 5)))
  }),
)

it.live("gives the new agent the answer to a Question the earlier one left open", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("Ask and work on")
    const [asking] = yield* f.transcript(id, settled(1))
    const question = asking?.parts.find((part) => Predicate.isTagged(part, "Question"))
    yield* switchTo(f, id, "codex")

    yield* f.client.AnswerRequest({
      threadId: id,
      requestId: question?.requestId ?? "",
      answer: AnswerQuestion.make({ answers: [{ chosen: ["Only source files"], text: null }] }),
    })

    const answered = (yield* f.transcript(id, settled(2))).at(-1)
    assert.equal(answered?.ranOn?.harness, "codex")
    assert.equal(answered?.message, "Which files should change?\nOnly source files")

    const told = handoffIn(f, answered)
    assert.include(told, "Question (answered): Which files should change? → Only source files")
    assert.include(told, "answer to a Question this Thread's agent asked")
  }),
)

it.live("hands the history over again until the new agent takes a message", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("Remember heron")
    yield* f.transcript(id, settled(1))
    yield* switchTo(f, id, "codex")
    assert.equal((yield* sentAndSettled(f, id, REFUSED_MESSAGE, 2))?.ended?.ending._tag, "Failed")

    const taken = handoffIn(f, yield* sentAndSettled(f, id, "Carry on", 3))
    assert.include(taken, "User: Remember heron")
    assert.include(taken, "Ended: failed: Refused")
  }),
)

it.live(
  "hands the history over again after a command, which its harness may have run without the agent",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const { id } = yield* f.start("Remember heron")
      yield* f.transcript(id, settled(1))
      yield* switchTo(f, id, "codex")
      yield* sentAndSettled(f, id, "/compact", 2)

      const taken = handoffIn(f, yield* sentAndSettled(f, id, "Carry on", 3))
      assert.include(taken, "User: Remember heron")
    }),
)

it.live("hands over the whole history when the harness lost the session it had", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("Remember heron")
    yield* f.transcript(id, settled(1))
    yield* switchTo(f, id, "codex")
    yield* sentAndSettled(f, id, "Remember otter", 2)

    rmSync(join(f.gates, `session-pi-${id}`))
    yield* switchTo(f, id, "pi")
    const back = handoffIn(f, yield* sentAndSettled(f, id, "And back", 3))
    assert.include(back, "taking over this Thread from Codex")
    assert.include(back, "User: Remember heron")
  }),
)

it.live("keeps the Permission mode from asking less on the new harness", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start()
    yield* f.transcript(id, settled(1))
    yield* switchTo(f, id, "claude-code")
    yield* f.client.ChangePermissionMode({ threadId: id, permissionMode: "auto" })
    assert.equal((yield* switchTo(f, id, "pi")).permissionMode, "acceptEdits")
    assert.equal((yield* switchTo(f, id, "claude-code")).permissionMode, "acceptEdits")
  }),
)

it.live("starts a side chat on the harness whose session it copies", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start()
    yield* f.transcript(id, settled(1))
    const unused = yield* f.client.OpenSideChat({ threadId: id })
    yield* switchTo(f, id, "codex")
    assert.equal((yield* f.client.OpenSideChat({ threadId: id })).harness, "pi")

    yield* sentAndSettled(f, id, "Carry on", 2)
    const again = yield* f.client.OpenSideChat({ threadId: id })
    assert.deepInclude(again, { id: unused.id, harness: "codex" })

    const refused = yield* switchTo(f, again.id, "pi").pipe(Effect.flip)
    assert.include(refused.message, "can't switch")
  }),
)

it.live("copies the session a side chat's Thread has when its first message is sent", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start()
    yield* f.transcript(id, settled(1))
    const unused = yield* f.client.OpenSideChat({ threadId: id })
    yield* f.client.ChangePermissionMode({ threadId: unused.id, permissionMode: "default" })
    yield* switchTo(f, id, "codex")
    yield* sentAndSettled(f, id, "Carry on", 2)

    const asked = yield* sentAndSettled(f, unused.id, "What changed?", 1)
    assert.equal(asked?.ranOn?.harness, "codex")

    const sideChat = (yield* f.threads).find((thread) => thread.id === unused.id)
    assert.equal(sideChat?.permissionMode, "default")
  }),
)

it.live("keeps a Lead able to reach a Thread that leaves pi, which ran on bypass for it", () =>
  Effect.gen(function* () {
    const { f, fromLead } = yield* leadWithAThread({
      harness: "claude-code",
      permissionMode: "auto",
    })

    const pi = createdBy(yield* fromLead(glassCall("create_thread", thisDevice("Say hi"))))

    assert.equal(pi.permissionMode, "bypassPermissions")
    assert.equal((yield* switchTo(f, pi.id, "codex")).permissionMode, "auto")
  }),
)

it.live("keeps a Thread in a Sandbox on its harness", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.startSandbox()
    const refused = yield* switchTo(f, id, "codex").pipe(Effect.flip)
    assert.include(refused.message, "Sandbox")
  }),
)
