// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { createImageViewer, ImageViewer } from "./ImageViewer"
import { InBackground } from "./inBackground"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it("closes when its Thread moves into the background, and stays closed when it returns", async () => {
  const warn = vi.spyOn(console, "warn")
  const viewer = createImageViewer()

  const shown = (background: boolean) => (
    <InBackground value={background}>
      <ImageViewer controller={viewer} />
    </InBackground>
  )

  const { rerender } = render(shown(false))

  act(() => {
    void viewer.open({ payload: { images: [{ src: "data:,", name: "sketch.png" }], index: 0 } })
  })
  await screen.findByRole("dialog")

  rerender(shown(true))

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  rerender(shown(false))

  expect(screen.queryByRole("dialog")).toBeNull()
  expect(warn).not.toHaveBeenCalled()
})
