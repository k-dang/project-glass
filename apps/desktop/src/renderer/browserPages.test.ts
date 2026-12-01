// @vitest-environment happy-dom
import { BROWSER_PARTITION } from "@glass/contracts/desktop"
import { expect, it } from "vite-plus/test"
import {
  type BrowserPage,
  holdBrowserPage,
  type PageChange,
  type PageCommand,
  releaseBrowserPage,
  remembered,
  stepPage,
} from "./browserPages"

const run = (changes: ReadonlyArray<PageChange>) => {
  let page: BrowserPage | null = null
  const commands: Array<PageCommand> = []

  for (const change of changes) {
    const [next, issued] = stepPage(page, change)
    page = next
    commands.push(...issued)
  }

  return { page, commands }
}

const ask = (id: string, restoreLastPage: boolean): PageChange => ({
  type: "asked",
  ask: { id, restoreLastPage },
  partition: "agent",
  lastAddress: "http://localhost:3000/settings",
})

it("restores the agent's fresh page to the Thread's last address, answering an ask naming an address before it loads", () => {
  const { page, commands } = run([
    ask("open", true),
    ask("open-address", false),
    { type: "started" },
    ask("read", true),
    { type: "loaded" },
  ])

  expect(commands).toEqual<Array<PageCommand>>([
    { type: "create", partition: "agent" },
    { type: "load", address: "http://localhost:3000/settings" },
    { type: "answer", asks: [{ id: "open-address", restoreLastPage: false }] },
    {
      type: "answer",
      asks: [
        { id: "open", restoreLastPage: true },
        { id: "read", restoreLastPage: true },
      ],
    },
  ])
  expect(page).toMatchObject({ agent: true, pane: false, phase: { tag: "ready" }, asks: [] })
})

it("loads the address the pane opens before its page starts in place of the agent's last one", () => {
  const { commands } = run([
    { type: "held", holder: "pane", partition: "pane" },
    ask("open", true),
    { type: "opened", address: "http://localhost:5173/" },
    { type: "started" },
  ])

  expect(commands).toContainEqual({ type: "load", address: "http://localhost:5173/" })
  expect(commands).not.toContainEqual(
    expect.objectContaining({ address: "http://localhost:3000/settings" }),
  )
})

it("refuses the agent's waiting asks when it lets go, and removes the page once nothing holds it", () => {
  const { page, commands } = run([
    { type: "held", holder: "pane", partition: "pane" },
    ask("open", true),
    { type: "released", holder: "agent" },
    { type: "started" },
    { type: "released", holder: "pane" },
    { type: "loaded" },
  ])

  expect(commands).toEqual<Array<PageCommand>>([
    { type: "create", partition: "pane" },
    { type: "refuse", asks: [{ id: "open", restoreLastPage: true }] },
    { type: "remove" },
  ])
  expect(page).toBeNull()
})

it("remembers the last address of a page the agent drives with no Browser pane showing it", () => {
  const page = holdBrowserPage("thread-away", "agent", BROWSER_PARTITION)

  page.dispatchEvent(Object.assign(new Event("did-navigate"), { url: "http://localhost:3000/" }))
  page.dispatchEvent(
    Object.assign(new Event("did-navigate-in-page"), {
      url: "http://localhost:3000/#billing",
      isMainFrame: true,
    }),
  )
  page.dispatchEvent(
    Object.assign(new Event("did-navigate-in-page"), {
      url: "http://localhost:3000/frame#inner",
      isMainFrame: false,
    }),
  )
  releaseBrowserPage("thread-away", "agent")

  expect(remembered("thread-away")).toBe("http://localhost:3000/#billing")
})

it("remembers no address from a page its Thread no longer has", () => {
  const gone = holdBrowserPage("thread-again", "pane", BROWSER_PARTITION)

  releaseBrowserPage("thread-again", "pane")
  holdBrowserPage("thread-again", "pane", BROWSER_PARTITION)
  gone.dispatchEvent(Object.assign(new Event("did-navigate"), { url: "http://localhost:3000/" }))
  releaseBrowserPage("thread-again", "pane")

  expect(remembered("thread-again")).toBeNull()
})
