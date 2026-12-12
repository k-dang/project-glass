// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { Button } from "./button"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("reports an error thrown from onClick, where ui-sdk would keep it in the button's state", async () => {
  const reportError = vi.fn<typeof globalThis.reportError>()
  vi.stubGlobal("reportError", reportError)
  const failure = new Error("Couldn't refresh")
  render(
    <Button
      onClick={() => {
        throw failure
      }}
    >
      Refresh
    </Button>,
  )

  await userEvent.setup().click(screen.getByRole("button", { name: "Refresh" }))

  expect(reportError).toHaveBeenCalledExactlyOnceWith(failure)
})
