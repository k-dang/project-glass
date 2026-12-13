import { assert, it } from "@effect/vitest"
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
    { name: "team:greet", description: "Greets the team." },
    { name: "greet", description: "Greets the user." },
  ])
  assert.deepStrictEqual(skillInput("/team:greet Sam and Ada", listed), {
    text: "$team:greet Sam and Ada",
    skill: { name: "team:greet", path: "/sent/greet/SKILL.md" },
  })
  assert.deepStrictEqual(skillInput("/greet", listed)?.skill.path, "/home/greet/SKILL.md")
  assert.isNull(skillInput("/off", listed))
  assert.isNull(skillInput("greet me", listed))
})
