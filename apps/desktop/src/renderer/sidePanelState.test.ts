import { expect, it } from "vite-plus/test"
import {
  closePane,
  openPane,
  type Pane,
  paneId,
  selectPane,
  showChat,
  shownPane,
  type SidePanelState,
  togglePanel,
} from "./sidePanelState"

const closed: SidePanelState = { open: false, panes: [], recent: [] }

const file = (path: string): Pane => ({ kind: "file", path })

const opened = (...panes: ReadonlyArray<Pane>) => panes.reduce(openPane, closed)

const ids = ({ panes }: SidePanelState) => panes.map(paneId)

it("replaces the New tab with the pane picked from it, even one that is already open", () => {
  const picking = opened(file("a"), { kind: "picker" })
  expect(ids(openPane(picking, file("b")))).toEqual(["file:a", "file:b"])

  const reopened = openPane(picking, file("a"))
  expect(ids(reopened)).toEqual(["file:a"])
  expect(shownPane(reopened)).toEqual(file("a"))
})

it("shows the most recently shown tab when the shown one closes, and leaves the shown one alone otherwise", () => {
  const panel = selectPane(opened(file("a"), file("b"), file("c")), "file:a")

  expect(shownPane(closePane(panel, "file:a"))).toEqual(file("c"))
  expect(shownPane(closePane(panel, "file:c"))).toEqual(file("a"))
})

it("keeps its tabs and the shown one while hidden", () => {
  const hidden = togglePanel(opened(file("a"), { kind: "browser" }))
  expect(shownPane(hidden)).toBeUndefined()
  expect(shownPane(togglePanel(hidden))).toEqual({ kind: "browser" })
  expect(ids(togglePanel(hidden))).toEqual(["file:a", "browser"])
})

it("starts on a New tab, and hides once its last tab closes", () => {
  const panel = togglePanel(closed)
  expect(shownPane(panel)).toEqual({ kind: "picker" })
  expect(closePane(panel, "picker")).toEqual(closed)
})

it("uncovers the chat by narrowing full-width Changes, and keeps the tab on show", () => {
  const panel = opened({ kind: "changes", wide: true }, file("a"))

  expect(shownPane(showChat(panel))).toEqual(file("a"))
  expect(shownPane(showChat(selectPane(panel, "changes")))).toEqual({
    kind: "changes",
    wide: false,
  })
})
