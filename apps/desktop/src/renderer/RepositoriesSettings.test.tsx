// @vitest-environment happy-dom
import {
  FollowedRepository,
  InvalidLocalCheckout,
  LocalCheckout,
  LocalRepository,
  ThreadError,
} from "@glass/contracts"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Effect } from "effect"
import { afterEach, expect, it, onTestFinished, vi } from "vite-plus/test"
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
    ["Choose folder for glass-demo/remote", "Unfollow glass-demo/remote"],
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

it("links the folder chosen for a followed repository, after saying why another can't be used", async () => {
  const links: Array<HeldCall<"LinkLocalCheckout">> = []
  const repository = new FollowedRepository({ owner: "glass-demo", repo: "greeter" })
  const linked = new LocalCheckout({ repository, path: "/code/greeter" })
  let checkouts: ReadonlyArray<LocalCheckout> = []

  const chooseFolder = vi
    .fn<typeof window.glass.chooseFolder>()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("/code/other")
    .mockResolvedValueOnce("/code/greeter")

  vi.stubGlobal("glass", { ...window.glass, chooseFolder })
  onTestFinished(() => void vi.unstubAllGlobals())

  const backend = testLayer({
    handlers: {
      ListFollowedRepositories: () => Effect.succeed([repository]),
      ListLocalCheckouts: () => Effect.sync(() => checkouts),
      LinkLocalCheckout: hold(links),
    },
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <RepositoryList />
    </RegistryProvider>,
  )

  const user = userEvent.setup()
  const choose = await screen.findByRole("button", { name: "Choose folder for glass-demo/greeter" })

  await user.click(choose)
  await user.click(choose)
  const refused = await next(links)
  expect(refused.payload).toEqual({ repository, path: "/code/other" })
  refused.answer(Effect.fail(new InvalidLocalCheckout({ message: "Not a clone." })))
  expect((await screen.findByRole("alert")).textContent).toContain("Not a clone.")

  await user.click(choose)
  const accepted = await next(links)
  expect(accepted.payload.path).toBe("/code/greeter")
  checkouts = [linked]
  accepted.answer(Effect.succeed(linked))

  await screen.findByRole("textbox", { name: "Setup command for glass-demo/greeter" })
  expect(screen.queryByRole("button", { name: "Choose folder for glass-demo/greeter" })).toBeNull()
  expect(screen.queryByRole("alert")).toBeNull()
})

it("shows a Local checkout's whole path on hover, and always its folder", async () => {
  const repository = new FollowedRepository({ owner: "glass-demo", repo: "greeter" })
  const path = "C:\\Users\\kevin\\dev\\greeter"

  const backend = testLayer({
    handlers: {
      ListLocalCheckouts: () => Effect.succeed([new LocalCheckout({ repository, path })]),
    },
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <RepositoryList />
    </RegistryProvider>,
  )

  const folder = await screen.findByText("\\greeter")
  expect(screen.queryByRole("tooltip")).toBeNull()

  await userEvent.hover(folder)
  expect((await screen.findByRole("tooltip")).textContent).toBe(path)
})
