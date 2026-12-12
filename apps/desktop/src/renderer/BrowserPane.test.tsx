// @vitest-environment happy-dom
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, it } from "vite-plus/test"
import { backendLayerAtom } from "./backend"
import { holdBrowserPage } from "./browserPages"
import { BrowserPane } from "./BrowserPane"
import { SidePanelLayout } from "./SidePanel"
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
    <RegistryProvider initialValues={[[backendLayerAtom, testLayer()]]}>
      <SidePanelLayout label="Pane layout" main={null}>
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
