import { PageNote, type PagePart, PageText, WebPage } from "@glass/contracts"
import { expect, it } from "vite-plus/test"
import { browserPane, type BrowserPaneEvent, browserPaneOf, noteEditorOf } from "./browserPaneState"

const rect = { top: 10, left: 10, bottom: 30, right: 200 }

const part = (excerpt: string): PagePart =>
  PageText.make({ selector: "body > p", heading: null, excerpt })

const after = (events: ReadonlyArray<BrowserPaneEvent>) =>
  events.reduce(browserPane, browserPaneOf("http://localhost:3000/"))

const navigated: BrowserPaneEvent = { type: "navigated", url: "http://localhost:3000/" }

it("shows that the Sandbox is stopped over a page that failed for it, until a page loads", () => {
  const stopped = after([
    navigated,
    { type: "failed", sandboxStopped: true },
    { type: "pickToggled", on: true },
  ])

  expect(stopped.shows).toEqual({ tag: "stopped" })
  expect(stopped.notes).toEqual({ tag: "reading" })
  expect(browserPane(stopped, navigated).shows).toEqual({ tag: "page" })
  expect(browserPane(stopped, { type: "failed", sandboxStopped: false }).shows).toEqual({
    tag: "page",
  })
})

it("keeps a note being written when a load fails for another reason", () => {
  const drafting = after([
    navigated,
    { type: "pickToggled", on: true },
    { type: "chose", pick: 1, part: part("Hello"), rect },
    { type: "typed", text: "Make this bigger" },
    { type: "failed", sandboxStopped: false },
  ])

  expect(noteEditorOf(drafting.notes)?.text).toBe("Make this bigger")
})

it("ends picking once a part is chosen, editing the last part the page chose", () => {
  const state = after([
    navigated,
    { type: "pickToggled", on: true },
    { type: "chose", pick: 1, part: part("five"), rect },
    { type: "chose", pick: 2, part: part("ten"), rect },
    { type: "pickToggled", on: true },
  ])

  expect(state.notes).toMatchObject({ of: { type: "drafting", pick: 2 } })
})

it("closes only the editor a save finished for, even one picked again after a reload, and opens no note over an open editor", () => {
  const note = new PageNote({
    id: "note-1",
    page: WebPage.make({ url: "http://localhost:3000/" }),
    part: part("refill"),
    text: "Make this ten",
  })

  const first = after([navigated, { type: "chose", pick: 1, part: part("five"), rect }])
  const saving = noteEditorOf(first.notes)!

  const events: ReadonlyArray<BrowserPaneEvent> = [
    { type: "loaded" },
    { type: "chose", pick: 1, part: part("ten"), rect },
    { type: "closed", of: saving.of },
    { type: "noteOpened", note, rect },
  ]

  expect(events.reduce(browserPane, first).notes).toMatchObject({ part: part("ten") })
})

it("keeps an open editor when the page moves to another fragment, and ends picking", () => {
  const drafting = after([navigated, { type: "chose", pick: 1, part: part("five"), rect }])
  const toFragment: BrowserPaneEvent = { type: "navigated", url: "http://localhost:3000/#limits" }

  expect(browserPane(drafting, toFragment).notes).toBe(drafting.notes)
  expect(
    browserPane(after([navigated, { type: "pickToggled", on: true }]), toFragment).notes,
  ).toEqual({ tag: "reading" })
  expect(
    browserPane(drafting, { type: "navigated", url: "http://localhost:3000/settings" }).notes,
  ).toEqual({ tag: "reading" })
})

it("moves an editor only with the rect the page measured for it", () => {
  const drafting = after([navigated, { type: "chose", pick: 1, part: part("five"), rect }])
  const below = { top: 50, left: 10, bottom: 70, right: 200 }

  expect(
    browserPane(drafting, { type: "moved", of: { type: "editing", id: "note-1" }, rect: below }),
  ).toBe(drafting)
  expect(
    browserPane(drafting, { type: "moved", of: { type: "drafting", pick: 1 }, rect: below }).notes,
  ).toMatchObject({ rect: below })
})
