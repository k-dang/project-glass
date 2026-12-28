import { assert, it } from "@effect/vitest"
import { asWritten } from "../../prompt"
import { type CodexDefaults, modelOverrides, skillCommands, skillInput } from "./codexSettings"
import type { Model, RequestResult } from "./protocol"

const model = (slug: string, efforts: ReadonlyArray<string>, defaultEffort: string): Model => ({
  model: slug,
  displayName: slug,
  hidden: false,
  isDefault: false,
  supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })),
  defaultReasoningEffort: defaultEffort,
})

const defaults: CodexDefaults = {
  models: [model("luna", ["low", "medium"], "medium"), model("sol", ["low", "high"], "high")],
  model: "luna",
  effort: "low",
}

it("runs a Thread's default model on the user's own effort, and a chosen model on its default effort", () => {
  assert.deepStrictEqual(modelOverrides({ model: null, effort: null }, defaults), {
    model: "luna",
    effort: "low",
  })
  assert.deepStrictEqual(modelOverrides({ model: "sol", effort: null }, defaults), {
    model: "sol",
    effort: "high",
  })
  assert.deepStrictEqual(modelOverrides({ model: "sol", effort: "low" }, defaults), {
    model: "sol",
    effort: "low",
  })
  assert.equal(modelOverrides({ model: "terra", effort: null }, defaults), "model")
  assert.equal(modelOverrides({ model: "luna", effort: "high" }, defaults), "effort")
})

const listed: RequestResult<"skills/list"> = {
  data: [
    {
      skills: [
        {
          name: "team:greet",
          description: "Greets the team.",
          path: "/sent/greet/SKILL.md",
          enabled: true,
        },
        {
          name: "greet",
          description: "Greets the user.",
          path: "/home/greet/SKILL.md",
          enabled: true,
        },
        {
          name: "greet",
          description: "Shadowed.",
          path: "/system/greet/SKILL.md",
          enabled: true,
        },
        {
          name: "off",
          description: "Disabled.",
          path: "/home/off/SKILL.md",
          enabled: false,
        },
      ],
    },
  ],
}

it("offers each enabled skill once as a Command, and sends one invoked as its Command as Codex's own mention", () => {
  assert.deepStrictEqual(skillCommands(listed), [
    { name: "team:greet", description: "Greets the team.", skill: "team:greet" },
    { name: "greet", description: "Greets the user.", skill: "greet" },
  ])
  assert.deepStrictEqual(skillInput(asWritten("/team:greet Sam and Ada"), listed), {
    text: "$team:greet Sam and Ada",
    skills: [{ name: "team:greet", path: "/sent/greet/SKILL.md" }],
  })
  assert.deepStrictEqual(skillInput(asWritten("/greet"), listed).skills, [
    { name: "greet", path: "/home/greet/SKILL.md" },
  ])
  assert.deepStrictEqual(skillInput(asWritten("/off"), listed), { text: "/off", skills: [] })
  assert.deepStrictEqual(skillInput(asWritten("greet me"), listed), {
    text: "greet me",
    skills: [],
  })
})

const fromAgent = (text: string) => skillInput({ written: "", blocks: [text] }, listed)

it("sends the skill another agent's message starts with, but not one it only mentions", () => {
  assert.deepStrictEqual(fromAgent("/greet Ada, not $team:greet"), {
    text: "$greet Ada, not $team:greet",
    skills: [{ name: "greet", path: "/home/greet/SKILL.md" }],
  })
  assert.deepStrictEqual(fromAgent("Use $greet").skills, [])
})

it("sends every skill the user's own words name, once each", () => {
  const written = "Then $greet Ada, $team:greet, and $greet."
  const blocks = ["<glass_feedback>\n$greet\n</glass_feedback>"]

  assert.deepStrictEqual(skillInput({ written, blocks }, listed), {
    text: `${written}\n\n${blocks[0]}`,
    skills: [
      { name: "team:greet", path: "/sent/greet/SKILL.md" },
      { name: "greet", path: "/home/greet/SKILL.md" },
    ],
  })
  assert.deepStrictEqual(skillInput({ written: "Look", blocks }, listed).skills, [])
})
