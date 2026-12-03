// @vitest-environment happy-dom
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, it } from "vite-plus/test"
import { backendLayerAtom } from "./backend"
import { threadFileAddress } from "./browserAddress"
import { holdBrowserPage } from "./browserPages"
import { BrowserPane } from "./BrowserPane"
import { testLayer } from "../../test/testBackend"
import { RegistryProvider } from "../../test/registry"

const browserPane = (threadId: string, sandbox: boolean, address: string) => {
  const page = holdBrowserPage(threadId, "pane", "test")
  let url = "about:blank"

  const navigate = (next: string) => {
    url = next
    page.dispatchEvent(Object.assign(new Event("did-navigate"), { url: next }))
  }

  Object.assign(page, {
    loadURL: async (next: string) => navigate(next),
    getURL: () => url,
    getTitle: () => "",
    canGoBack: () => false,
    canGoForward: () => false,
    send: () => undefined,
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, testLayer({})]]}>
      <BrowserPane
        threadId={threadId}
        sandbox={sandbox}
        address={address}
        lastEnded={null}
        onClose={() => undefined}
        ref={null}
      />
    </RegistryProvider>,
  )

  page.dispatchEvent(new Event("dom-ready"))

  return {
    agentNavigates: (next: string) => act(() => navigate(next)),
    failsToLoad: (validatedURL: string) =>
      act(
        () =>
          void page.dispatchEvent(
            Object.assign(new Event("did-fail-load"), {
              errorCode: -120,
              validatedURL,
              isMainFrame: true,
            }),
          ),
      ),
  }
}

const addressBar = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Address" })

const pickElement = () => screen.getByRole<HTMLButtonElement>("button", { name: "Pick element" })

it("says the Sandbox is stopped over a localhost page that couldn't load, until a page loads", async () => {
  Object.assign(window, { glass: { sandboxStopped: async () => true } })
  const pane = browserPane("thread-stopped", true, "http://localhost:3000/")

  await waitFor(() => expect(pickElement().disabled).toBe(false))
  pane.failsToLoad("http://localhost:3000/")

  await screen.findByText(/This Thread's Sandbox is stopped/)
  expect(pickElement().disabled).toBe(true)

  pane.agentNavigates("http://localhost:3000/")

  expect(screen.queryByText(/This Thread's Sandbox is stopped/)).toBeNull()
})

it("keeps what you are typing in the address bar while the agent navigates", async () => {
  const pane = browserPane("thread-typing", false, "http://localhost:3000/")
  const user = userEvent.setup()

  await waitFor(() => expect(pickElement().disabled).toBe(false))
  await user.clear(addressBar())
  await user.type(addressBar(), "localhost:51")
  pane.agentNavigates("http://localhost:3000/settings")

  expect(addressBar().value).toBe("localhost:51")

  await user.click(pickElement())

  expect(addressBar().value).toBe("http://localhost:3000/settings")
})

it("keeps Pick element off on another Thread's file, which takes no Feedback notes", async () => {
  const address = threadFileAddress("thread-other", "docs/plan.html")
  browserPane("thread-files", false, address)

  await waitFor(() => expect(addressBar().value).toBe(address))

  expect(pickElement().disabled).toBe(true)
})
