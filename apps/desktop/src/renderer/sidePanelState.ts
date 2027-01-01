import { type PullRequestRef, referenceKey } from "@glass/contracts"
import { Atom } from "effect/reactivity"

export type Pane =
  | { readonly kind: "picker" }
  | { readonly kind: "changes"; readonly wide: boolean }
  | { readonly kind: "highlights" }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "browser" }
  | { readonly kind: "pullRequest"; readonly pullRequest: PullRequestRef }
  | { readonly kind: "lead" }
  | { readonly kind: "sideChat"; readonly threadId: string }

export interface SidePanelState {
  readonly open: boolean
  readonly panes: ReadonlyArray<Pane>
  readonly recent: ReadonlyArray<string>
}

export const paneId = (pane: Pane) => {
  if (pane.kind === "file") return `file:${pane.path}`

  if (pane.kind === "pullRequest") return `pullRequest:${referenceKey(pane.pullRequest)}`

  if (pane.kind === "sideChat") return `sideChat:${pane.threadId}`

  return pane.kind
}

export const shownPane = ({ open, panes, recent }: SidePanelState) =>
  open ? panes.find((pane) => paneId(pane) === recent[0]) : undefined

export const selectPane = (panel: SidePanelState, id: string): SidePanelState => ({
  ...panel,
  open: true,
  recent: [id, ...panel.recent.filter((other) => other !== id)],
})

export const closePane = (panel: SidePanelState, id: string): SidePanelState => {
  const panes = panel.panes.filter((pane) => paneId(pane) !== id)

  return {
    open: panel.open && panes.length > 0,
    panes,
    recent: panel.recent.filter((other) => other !== id),
  }
}

export const openPane = (panel: SidePanelState, pane: Pane): SidePanelState => {
  const id = paneId(pane)
  const picked = panel.recent[0] === "picker" && id !== "picker"
  const kept = picked ? closePane(panel, "picker") : panel

  const panes = kept.panes.some((other) => paneId(other) === id)
    ? kept.panes.map((other) => (paneId(other) === id ? pane : other))
    : [...kept.panes, pane]

  return selectPane({ ...kept, panes }, id)
}

export const togglePanel = (panel: SidePanelState): SidePanelState =>
  panel.panes.length === 0 ? openPane(panel, { kind: "picker" }) : { ...panel, open: !panel.open }

export const showChat = (panel: SidePanelState): SidePanelState => ({
  ...panel,
  panes: panel.panes.map((pane) => (pane.kind === "changes" ? { ...pane, wide: false } : pane)),
})

export const requestedPaneAtom = Atom.family((_threadId: string) =>
  Atom.make<Pane | "chat" | null>(null),
)
