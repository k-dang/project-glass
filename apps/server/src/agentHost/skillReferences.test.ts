import { assert, it } from "@effect/vitest"
import { asWritten } from "../prompt"
import { claudeTexts } from "./skillReferences"

const offered = [
  { name: "greet", description: "", skill: "greet" },
  { name: "team:plan", description: "", skill: "team:plan" },
  { name: "compact", description: "" },
]

const feedback = "<glass_feedback>\nUse $greet\n</glass_feedback>"

const blocks = [feedback]

it("ends a message to Claude Code with the last skill it names, after the whole message", () => {
  assert.deepStrictEqual(
    claudeTexts({ written: "Use $team:plan, then $greet, for Ada", blocks }, offered),
    [`Use /team:plan, then /greet, for Ada\n\n${feedback}`, "/greet , for Ada"],
  )
})

it("sends Claude Code one text when the skill or a Command starts the message", () => {
  assert.deepStrictEqual(claudeTexts({ written: "$greet Ada", blocks }, offered), [
    `/greet Ada\n\n${feedback}`,
  ])
  assert.deepStrictEqual(claudeTexts(asWritten("/compact keep $greet"), offered), [
    "/compact keep /greet",
  ])
})

it("leaves a message to Claude Code alone when only Glass's blocks or no skill is named", () => {
  assert.deepStrictEqual(claudeTexts({ written: "Look", blocks }, offered), [`Look\n\n${feedback}`])
  assert.deepStrictEqual(claudeTexts(asWritten("Set $HOME and $compact"), offered), [
    "Set $HOME and $compact",
  ])
})
