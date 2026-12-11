// @vitest-environment happy-dom
import { SkillPackNameTaken, SkillPackSource } from "@glass/contracts"
import { cleanup, screen, within } from "@testing-library/react"
import { Effect } from "effect"
import { afterEach, expect, it } from "vite-plus/test"
import { skillFile } from "../../../server/test/desktopTests"
import { SkillPacksSettings } from "./SkillPacks"
import { FakeGitHub, hold, next, type TestBackend, type HeldCall } from "../../test/testBackend"
import { renderWithBackend } from "../../test/app"

afterEach(cleanup)

const acmeSkills = { owner: "acme", repo: "skills" }

const teamUrl = "https://github.com/acme/skills/tree/main/skills/team"

const source = new SkillPackSource({
  owner: "acme",
  repo: "skills",
  ref: "main",
  path: "skills/team",
})

const architect = skillFile("architect", "Shape a design.")

const mount = (backend: TestBackend) => renderWithBackend(<SkillPacksSettings />, backend)

const headOfMain = Effect.map(FakeGitHub, (github) => github.commit(acmeSkills, "main")!)

it("previews a pack, refuses a taken name, and adds it under the chosen name", async () => {
  const { user, call } = mount({
    setup: (client) =>
      Effect.gen(function* () {
        const commit = (yield* FakeGitHub).pushRepository(acmeSkills, "main", {
          "skills/team/architect/SKILL.md": architect,
          "skills/team/silent/SKILL.md": "---\nname: silent\n---\n",
        })

        yield* client.AddSkillPack({ source, commit, name: "team" })
      }),
  })

  const commit = await call(() => headOfMain)

  await user.type(await screen.findByRole("textbox", { name: "GitHub URL" }), teamUrl)
  await user.click(screen.getByRole("button", { name: "Preview" }))

  const preview = within(await screen.findByRole("form", { name: "Skill pack preview" }))

  expect(preview.getByRole("list", { name: "Skills" }).textContent).toBe(
    "architect · Shape a design.",
  )
  expect(preview.getByRole("list", { name: "Skipped" }).textContent).toBe(
    "silent · SKILL.md has no description.",
  )
  expect(preview.getByText("You already have a pack named team.")).toBeDefined()
  expect(preview.getByRole("button", { name: "Add pack" })).toHaveProperty("disabled", true)

  const name = preview.getByRole("textbox", { name: "Name" })

  await user.clear(name)
  await user.type(name, "team-two")
  await user.click(preview.getByRole("button", { name: "Add pack" }))

  expect((await screen.findByText("team-two")).closest("li")?.textContent).toContain(
    commit.slice(0, 7),
  )
  expect(screen.queryByRole("form", { name: "Skill pack preview" })).toBeNull()
  expect(screen.getByRole("textbox", { name: "GitHub URL" })).toHaveProperty("value", "")
})

it("keeps the preview open with the problem when adding fails", async () => {
  const { user } = mount({
    seed: Effect.map(FakeGitHub, (github) =>
      github.pushRepository(acmeSkills, "main", { "skills/team/architect/SKILL.md": architect }),
    ),
    handlers: { AddSkillPack: ({ name }) => Effect.fail(new SkillPackNameTaken({ name })) },
  })

  await user.type(await screen.findByRole("textbox", { name: "GitHub URL" }), teamUrl)
  await user.click(screen.getByRole("button", { name: "Preview" }))
  await user.click(await screen.findByRole("button", { name: "Add pack" }))

  expect(await screen.findByText("That name is taken")).toBeDefined()
  expect(screen.getByRole("form", { name: "Skill pack preview" })).toBeDefined()
})

it("shows what an update changes and moves the pin only when confirmed", async () => {
  const updates: Array<HeldCall<"UpdateSkillPack">> = []

  const { user, call } = mount({
    setup: (client) =>
      Effect.gen(function* () {
        const github = yield* FakeGitHub

        const first = github.pushRepository(acmeSkills, "main", {
          "skills/team/architect/SKILL.md": architect,
        })

        github.pushRepository(acmeSkills, "main", {
          "skills/team/architect/SKILL.md": `${architect}\nAsk about the seams.\n`,
          "skills/team/critic/SKILL.md": skillFile("critic", "Find the flaws."),
        })

        yield* client.AddSkillPack({ source, commit: first, name: "team" })
      }),
    handlers: { UpdateSkillPack: hold(updates) },
  })

  const [first, second] = await call((client) =>
    Effect.all([Effect.map(client.ListSkillPacks(), ([pack]) => pack!.commit), headOfMain]),
  )

  await user.click(await screen.findByRole("button", { name: "Update team" }))

  const update = within(await screen.findByLabelText("Update team", { selector: "div" }))

  expect(update.getByText(`${first.slice(0, 7)} → ${second.slice(0, 7)}`)).toBeDefined()
  expect(update.getByRole("list", { name: "Added" }).textContent).toBe("critic · Find the flaws.")
  expect(update.getByRole("list", { name: "Changed" }).textContent).toBe(
    "architect · Shape a design.",
  )
  expect(updates).toHaveLength(0)

  await user.click(update.getByRole("button", { name: `Update to ${second.slice(0, 7)}` }))

  const moving = await next(updates)
  expect(moving.payload).toEqual({ name: "team", commit: second })
  moving.proceed()

  expect(await screen.findByText(second.slice(0, 7))).toBeDefined()
  expect(screen.queryByLabelText("Update team", { selector: "div" })).toBeNull()
})
