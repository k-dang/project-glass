// @vitest-environment happy-dom
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, it } from "vite-plus/test"
import { backendLayerAtom } from "./backend"
import { BrowserPane } from "./BrowserPane"
import { SidePanelLayout } from "./SidePanel"
import { testLayer } from "../../test/testBackend"
import { RegistryProvider } from "../../test/registry"

const browserPane = (threadId: string, sandbox: boolean, address: string | null) => {
  render(
    <RegistryProvider initialValues={[[backendLayerAtom, testLayer()]]}>
      <SidePanelLayout label="Pane layout">
        <BrowserPane
          threadId={threadId}
          sandbox={sandbox}
          address={address}
          lastEnded={null}
          onClose={() => undefined}
          ref={null}
        />
      </SidePanelLayout>
    </RegistryProvider>,
  )

  const page = document.querySelector("webview")!

  const navigate = (next: string) => {
    page.dispatchEvent(Object.assign(new Event("did-navigate"), { url: next }))
  }

  Object.assign(page, {
    loadURL: async (next: string) => navigate(next),
    canGoBack: () => false,
    canGoForward: () => false,
    send: () => undefined,
  })

  act(() => void page.dispatchEvent(new Event("dom-ready")))

  return {
    page,
    navigates: (next: string) => act(() => navigate(next)),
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

it("keeps what you are typing in the address bar while the page navigates", async () => {
  const pane = browserPane("thread-typing", false, "http://localhost:3000/")
  const user = userEvent.setup()

  await waitFor(() => expect(pickElement().disabled).toBe(false))
  await user.clear(addressBar())
  await user.type(addressBar(), "localhost:51")
  pane.navigates("http://localhost:3000/settings")

  expect(addressBar().value).toBe("localhost:51")

  await user.click(pickElement())

  expect(addressBar().value).toBe("http://localhost:3000/settings")
})

it("opens a Thread's Browser pane at the last address it showed", () => {
  localStorage.setItem("glass.browserPane.thread-remembered", "http://localhost:3000/docs")

  const { page } = browserPane("thread-remembered", false, null)

  expect(page.getAttribute("src")).toBe("about:blank")
  expect(addressBar().value).toBe("http://localhost:3000/docs")
})
