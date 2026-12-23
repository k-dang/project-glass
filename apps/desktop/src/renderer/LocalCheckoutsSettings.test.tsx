// @vitest-environment happy-dom
import { FollowedRepository, LocalCheckout } from "@glass/contracts"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Effect } from "effect"
import { afterEach, expect, it } from "vite-plus/test"
import { RegistryProvider } from "../../test/registry"
import { type HeldCall, hold, next, testLayer } from "../../test/testBackend"
import { backendLayerAtom } from "./backend"
import { LocalCheckoutsSettings } from "./LocalCheckoutsSettings"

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
      <LocalCheckoutsSettings />
    </RegistryProvider>,
  )

  const user = userEvent.setup()
  const field = await screen.findByRole("textbox", { name: "glass-demo/greeter" })

  await user.type(field, " pnpm install {Enter}")
  const set = await next(saves)
  expect(set.payload.command).toBe("pnpm install")
  checkout = new LocalCheckout({ repository, path: checkout.path, setupCommand: "pnpm install" })
  set.answer(Effect.void)

  await user.clear(field)
  await user.tab()
  expect((await next(saves)).payload.command).toBeNull()
})
