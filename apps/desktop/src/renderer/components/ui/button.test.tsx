// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { Button } from "./button"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("leaves pending state and handled rejections to the caller", async () => {
  const user = userEvent.setup()
  const reportError = vi.fn<typeof globalThis.reportError>()
  vi.stubGlobal("reportError", reportError)
  const request = Promise.withResolvers<void>()
  const refresh = vi.fn<() => Promise<void>>(() => request.promise)
  render(<Button onClick={refresh}>Refresh</Button>)
  const button = screen.getByRole("button", { name: "Refresh" })

  await user.click(button)
  expect(button.getAttribute("aria-busy")).not.toBe("true")
  await user.click(button)
  expect(refresh).toHaveBeenCalledTimes(2)

  const failure = new Error("Offline")
  request.reject(failure)
  await expect(request.promise).rejects.toBe(failure)
  expect(reportError).not.toHaveBeenCalled()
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
