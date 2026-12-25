import type { Thread } from "@glass/contracts"
import { Atom } from "effect/reactivity"
import { createContext } from "react"

export type Artifact =
  | { readonly kind: "target"; readonly target: string }
  | { readonly kind: "visualization"; readonly id: string; readonly title: string }

export const artifactKey = (artifact: Artifact) =>
  artifact.kind === "target" ? artifact.target : `visualization:${artifact.id}`

interface ArtifactViewState {
  readonly open: boolean
  readonly shown: { readonly threadId: string; readonly artifact: Artifact } | null
}

const closed: ArtifactViewState = { open: false, shown: null }

const artifactViewStateAtom = Atom.make(closed).pipe(Atom.keepAlive)

export const artifactViewAtom = Atom.writable(
  (get) => get(artifactViewStateAtom),
  (ctx, shown: ArtifactViewState["shown"]) =>
    ctx.set(
      artifactViewStateAtom,
      shown === null ? { ...ctx.get(artifactViewStateAtom), open: false } : { open: true, shown },
    ),
)

export const TranscriptThread = createContext<Thread | null>(null)
