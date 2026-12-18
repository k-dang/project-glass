import { assert, it } from "@effect/vitest"
import { mapStrings, normalizer } from "./replay"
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
