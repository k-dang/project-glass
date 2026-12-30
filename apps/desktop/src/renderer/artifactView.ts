import type { Thread } from "@glass/contracts"
import { Atom } from "effect/reactivity"
import { createContext } from "react"

export type Artifact =
  | { readonly kind: "target"; readonly target: string }
  | { readonly kind: "visualization"; readonly id: string; readonly title: string }
  | { readonly kind: "decision"; readonly issue: number }

export const artifactKey = (artifact: Artifact) => {
  if (artifact.kind === "decision") return `decision:${artifact.issue}`

  return artifact.kind === "target" ? artifact.target : `visualization:${artifact.id}`
}

interface Shown {
  readonly threadId: string
  readonly artifact: Artifact
}

interface ArtifactViewState {
  readonly open: boolean
  readonly shown: Shown | null
  readonly reopens: number
}

const closed: ArtifactViewState = { open: false, shown: null, reopens: 0 }

const isSame = (one: Shown | null, other: Shown) =>
  one !== null &&
  one.threadId === other.threadId &&
  artifactKey(one.artifact) === artifactKey(other.artifact)

const artifactViewStateAtom = Atom.make(closed).pipe(Atom.keepAlive)

export const artifactViewAtom = Atom.writable(
  (get) => get(artifactViewStateAtom),
  (ctx, shown: Shown | null) => {
    const state = ctx.get(artifactViewStateAtom)

    ctx.set(
      artifactViewStateAtom,
      shown === null
        ? { ...state, open: false }
        : {
            open: true,
            shown,
            reopens: state.open && isSame(state.shown, shown) ? state.reopens + 1 : 0,
          },
    )
  },
)

export const VisualizationsAsLinks = createContext(false)

export const TranscriptThread = createContext<Thread | null>(null)
