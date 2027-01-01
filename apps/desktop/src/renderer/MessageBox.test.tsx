// @vitest-environment happy-dom
import { fileMention } from "@glass/contracts"
import { render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { RegistryProvider } from "../../test/registry"
import { thread } from "../../test/thread"
import { MessageBox } from "./MessageBox"

afterEach(() => vi.restoreAllMocks())

const box = (message: string) => (
  <RegistryProvider>
    <MessageBox
      composed={{ message, images: [] }}
      setComposed={() => {}}
      label="Message"
      placeholder="Write a message"
      blocked={false}
      problem={null}
      send={async () => true}
      steer={null}
      recall={null}
      onStop={null}
      place={thread.place}
    />
  </RegistryProvider>
)

it("shows a mention put into an open composer without flushing inside an effect", async () => {
  const error = vi.spyOn(console, "error")
  const { rerender } = render(box(""))

  rerender(box(`See ${fileMention("src/a.ts")}`))

  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "Message" }).textContent).toContain("a.ts"),
  )
  expect(error).not.toHaveBeenCalledWith(expect.stringContaining("flushSync was called"))
})
