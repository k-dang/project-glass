// @vitest-environment happy-dom
import { InvalidWorktreesFolder } from "@glass/contracts"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Effect } from "effect"
import { afterEach, expect, it } from "vite-plus/test"
import { RegistryProvider } from "../../test/registry"
import { type HeldCall, hold, next, testLayer } from "../../test/testBackend"
import { backendLayerAtom } from "./backend"
import { WorktreesSettings } from "./WorktreesSettings"

afterEach(cleanup)

it("keeps a refused folder in the field to fix, and goes back to the default when emptied", async () => {
  const saves: Array<HeldCall<"SetWorktreesFolder">> = []
  let folder: string | null = null

  const backend = testLayer({
    handlers: {
      GetWorktreesFolder: () => Effect.sync(() => folder),
      SetWorktreesFolder: hold(saves),
    },
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <WorktreesSettings />
    </RegistryProvider>,
  )

  const user = userEvent.setup()
  const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Worktrees folder" })
  expect(field.value).toBe("")

  await user.type(field, "worktrees{Enter}")
  const refused = await next(saves)
  expect(refused.payload.folder).toBe("worktrees")
  refused.answer(Effect.fail(new InvalidWorktreesFolder({ message: "Not a full path." })))
  expect(await screen.findByText("Not a full path.")).toBeTruthy()
  expect(field.value).toBe("worktrees")

  await user.clear(field)
  await user.type(field, " /fast/worktrees {Enter}")
  const chosen = await next(saves)
  expect(chosen.payload.folder).toBe("/fast/worktrees")
  folder = "/fast/worktrees"
  chosen.answer(Effect.succeed(folder))
  await screen.findByDisplayValue((value) => value === "/fast/worktrees")
  expect(screen.queryByText("Not a full path.")).toBeNull()

  await user.clear(field)
  await user.tab()
  expect((await next(saves)).payload.folder).toBeNull()
})
