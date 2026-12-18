import { assert, it } from "@effect/vitest"
import { mapStrings, normalizer } from "./replay"
import { codexConversation } from "./codexProtocol"
import { checkClaudeSkills, redactSession } from "./sessionTape"

it("keeps only the session's skills when Codex discovers the Windows profile", () => {
  const profile = "C:\\Users\\developer"
  const folder = profile + "\\Temp\\test\\work"
  const home = profile + "\\Temp\\test\\.codex"
  const normalize = normalizer({ "<profile>": profile, "<folder>": folder, "<codex-home>": home })

  const skills = [
    { path: profile + "\\.agents\\skills\\personal\\SKILL.md", description: "Private" },
    { path: "D:\\elsewhere\\SKILL.md" },
    { path: folder + "\\.agents\\skills\\local\\SKILL.md" },
    { path: home + "\\skills\\greet\\SKILL.md" },
    { path: folder + ".skills-123\\team\\skills\\greet\\SKILL.md" },
  ]

  const frame = { result: { data: [{ skills }] } }

  assert.deepStrictEqual(redactSession(mapStrings(frame, normalize)), {
    result: {
      data: [
        {
          skills: [
            { path: "<folder>/.agents/skills/local/SKILL.md" },
            { path: "<codex-home>/skills/greet/SKILL.md" },
            { path: "<folder>.skills-123/team/skills/greet/SKILL.md" },
          ],
        },
      ],
    },
  })
})

const claudeReply = (name: string, builtin: boolean) => ({
  in: {
    response: { response: { commands: [{ name, builtin, description: "Private (project)" }] } },
  },
})

it("refuses to save Claude commands or skill names discovered outside the test workspace", () => {
  const init = { in: { type: "system", subtype: "init", skills: ["personal"] } }

  assert.throws(
    () => checkClaudeSkills("claude-deny", [claudeReply("personal", false)]),
    /outside the fixture/,
  )
  assert.throws(
    () => checkClaudeSkills("claude-deny", [claudeReply("debug", true), init]),
    /unknown Claude skill/,
  )
  checkClaudeSkills("claude-skill-pack", [
    claudeReply("team:greet", false),
    claudeReply("debug", true),
  ])
})

const accepted = () => true

const futureCodex = () =>
  codexConversation(
    accepted,
    new Map([
      ["turn/steer", { side: "out" as const, message: accepted, response: accepted }],
      ["item/started", { side: "in" as const, message: accepted }],
    ]),
  )

const item = (type: string) => ({
  method: "item/started",
  params: { threadId: "t", item: { id: "i", type } },
})

it("rejects messages the CLI accepts but Glass would silently discard", () => {
  const { check } = futureCodex()

  assert.isUndefined(check("in", item("newTool")))
  assert.include(check("in", item("agentMessage")) ?? "", "Glass cannot read")
  assert.isUndefined(check("out", { method: "turn/steer", id: 1 }))
  assert.include(check("in", { id: 1, result: { renamedId: "turn" } }) ?? "", "Glass cannot read")
})

it("pairs Codex replies by direction and refuses to save an incomplete exchange", () => {
  const { check, finish } = futureCodex()
  const sent = { method: "turn/steer", id: 1 }
  const result = { id: 1, result: { turnId: "u" } }
  assert.isUndefined(check("out", sent))
  assert.isDefined(check("out", sent))
  assert.isDefined(finish())
  assert.isUndefined(check("in", { method: "another/request", id: 1 }))
  assert.isUndefined(check("out", { id: 1, error: { code: -32601, message: "Unsupported" } }))
  assert.isDefined(check("in", { ...result, error: { code: 123, message: "Conflict" } }))
  assert.isUndefined(check("in", result))
  assert.isDefined(check("in", result))
  assert.isUndefined(finish())
})
