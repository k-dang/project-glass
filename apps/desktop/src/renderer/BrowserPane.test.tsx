// @vitest-environment happy-dom
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createRef } from "react"
import { expect, it, vi } from "vite-plus/test"
import { backendLayerAtom } from "./backend"
import { BrowserPane, type BrowserPaneHandle } from "./BrowserPane"
import { SidePanelLayout } from "./SidePanel"
import { testLayer } from "../../test/testBackend"
import { RegistryProvider } from "../../test/registry"

const navigate = (url: string) =>
  void document
    .querySelector("webview")!
    .dispatchEvent(Object.assign(new Event("did-navigate"), { url }))

const browserPane = (
  threadId: string,
  sandbox: boolean,
  address: string | null,
  ready: "early" | "later" | "now" = "now",
) => {
  const pane = createRef<BrowserPaneHandle>()
  const loads: string[] = []

  const attach = () => {
    const page = document.querySelector("webview")!

    Object.assign(page, {
      loadURL: async (next: string) => {
        loads.push(next)
        navigate(next)
      },
      canGoBack: () => false,
      canGoForward: () => false,
      send: () => undefined,
    })

    page.dispatchEvent(new Event("dom-ready"))
  }

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, testLayer()]]}>
      <SidePanelLayout label="Pane layout">
        <BrowserPane
          threadId={threadId}
          sandbox={sandbox}
          address={address}
          lastEnded={null}
          onClose={() => undefined}
          ref={
            ready === "early"
              ? (handle) => {
                  if (handle !== null) attach()
                }
              : pane
          }
        />
      </SidePanelLayout>
    </RegistryProvider>,
  )

  const page = document.querySelector("webview")!

  if (ready === "now") act(attach)

  return {
    page,
    pane,
    loads,
    attach,
    navigates: (url: string) => act(() => navigate(url)),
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

it("loads the opening address when the guest is ready before effects run", () => {
  const { loads } = browserPane("early", true, "http://localhost:3000/", "early")
  expect(loads).toEqual(["http://localhost:3000/"])
})

it("opens an address submitted in the same turn as the guest becomes ready", () => {
  const { loads, attach, pane } = browserPane("during", true, null, "later")
  act(() => {
    attach()
    pane.current!.open("http://localhost:3001/")
  })
  expect(loads).toEqual(["http://localhost:3001/"])
})

it("ignores an old Sandbox status while the next page is opening", async ({ onTestFinished }) => {
  const status = Promise.withResolvers<boolean>()
  vi.stubGlobal("glass", { sandboxStopped: () => status.promise })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const { pane, page, failsToLoad } = browserPane("next", true, null)
  failsToLoad("http://localhost:3000/")
  Object.assign(page, { loadURL: async () => undefined })
  act(() => pane.current!.open("http://localhost:3001/"))
  await act(async () => {
    status.resolve(true)
    await status.promise
  })
  expect(screen.queryByText(/Sandbox is stopped/)).toBeNull()
})
