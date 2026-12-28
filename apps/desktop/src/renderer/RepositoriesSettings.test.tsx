// @vitest-environment happy-dom
import { FollowedRepository, LocalCheckout, LocalRepository, ThreadError } from "@glass/contracts"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Effect } from "effect"
import { afterEach, expect, it } from "vite-plus/test"
import { RegistryProvider } from "../../test/registry"
import { type HeldCall, hold, next, testLayer } from "../../test/testBackend"
import { backendLayerAtom } from "./backend"
import { RepositoryList } from "./RepositoriesSettings"

afterEach(cleanup)

it("saves a Local checkout's setup command, and clears it when the field is emptied", async () => {
  const saves: Array<HeldCall<"SetSetupCommand">> = []
  const repository = new FollowedRepository({ owner: "glass-demo", repo: "greeter" })
  let checkout = new LocalCheckout({ repository, path: "/code/greeter" })

  const backend = testLayer({
    handlers: {
      ListLocalCheckouts: () => Effect.sync(() => [checkout]),
      SetSetupCommand: hold(saves),
    },
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <RepositoryList />
    </RegistryProvider>,
  )

  const user = userEvent.setup()
  const field = await screen.findByRole("textbox", { name: "Setup command for glass-demo/greeter" })

  await user.type(field, " pnpm install {Enter}")
  const set = await next(saves)
  expect(set.payload.command).toBe("pnpm install")
  checkout = new LocalCheckout({ repository, path: checkout.path, setupCommand: "pnpm install" })
  set.answer(Effect.void)

  await user.clear(field)
  await user.tab()
  expect((await next(saves)).payload.command).toBeNull()
})

it("lists a repository once when it is both followed and checked out, and offers to follow the rest", async () => {
  const greeter = new FollowedRepository({ owner: "glass-demo", repo: "greeter" })
  const remote = new FollowedRepository({ owner: "glass-demo", repo: "remote" })
  const unfollowed = new FollowedRepository({ owner: "glass-demo", repo: "scratch" })

  const backend = testLayer({
    handlers: {
      ListFollowedRepositories: () => Effect.succeed([greeter, remote]),
      ListLocalCheckouts: () =>
        Effect.succeed([
          new LocalCheckout({
            repository: greeter,
            path: "/code/greeter",
          }),
          new LocalCheckout({ repository: unfollowed, path: "/code/scratch" }),
          new LocalCheckout({
            repository: new LocalRepository({ path: "/code/offline" }),
            path: "/code/offline",
          }),
        ]),
    },
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <RepositoryList />
    </RegistryProvider>,
  )

  await screen.findByRole("textbox", { name: "Setup command for glass-demo/greeter" })
  const rows = within(screen.getByRole("list", { name: "Repositories" })).getAllByRole("listitem")

  expect(
    rows.map((row) =>
      within(row)
        .queryAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ),
  ).toEqual([
    ["Unfollow glass-demo/greeter"],
    ["Unfollow glass-demo/remote"],
    ["Follow glass-demo/scratch"],
    [],
  ])
  expect(within(rows[3]!).getByRole("textbox", { name: "Setup command for offline" })).toBeTruthy()
})

it("shows the problem instead of half a list when Local checkouts can't be read, until Retry", async () => {
  const repository = new FollowedRepository({ owner: "glass-demo", repo: "greeter" })
  let failing = true

  const backend = testLayer({
    handlers: {
      ListFollowedRepositories: () => Effect.succeed([repository]),
      ListLocalCheckouts: () =>
        Effect.suspend(() =>
          failing
            ? Effect.fail(new ThreadError({ message: "Disk full." }))
            : Effect.succeed([new LocalCheckout({ repository, path: "/code/greeter" })]),
        ),
    },
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <RepositoryList />
    </RegistryProvider>,
  )

  expect((await screen.findByRole("alert")).textContent).toContain("Disk full.")
  expect(screen.queryByRole("list", { name: "Repositories" })).toBeNull()

  failing = false
  await userEvent.click(screen.getByRole("button", { name: "Retry" }))
  await screen.findByRole("textbox", { name: "Setup command for glass-demo/greeter" })
  expect(screen.queryByRole("alert")).toBeNull()
})
