import type { FileDiffMetadata, PostRenderPhase } from "@pierre/diffs"
import type { ParsedFile } from "./changesView"

export interface NearbyHighlightViewer {
  readonly getContainerElement: () => { readonly clientHeight: number } | null | undefined
  readonly getTopForItem: (id: string) => number | undefined
  readonly getItem: (id: string) => { readonly collapsed?: boolean } | undefined
}

export interface NearbyHighlightState {
  readonly primed: Set<string>
  readonly walked: Set<string>
}

export const emptyNearbyHighlights = (): NearbyHighlightState => ({
  primed: new Set(),
  walked: new Set(),
})

const fileKey = (entry: ParsedFile) => entry.fileDiff.cacheKey ?? entry.file.path

export const primeNearbyHighlights = (
  phase: PostRenderPhase,
  context: {
    readonly type: string
    readonly index: number
    readonly top: number
    readonly height: number
    readonly item: {
      readonly id: string
      readonly collapsed?: boolean | undefined
      readonly fileDiff?: FileDiffMetadata | undefined
    }
    readonly instance: {
      readonly primeHighlightCache: (fileDiff: FileDiffMetadata) => Promise<void>
    }
  },
  files: ReadonlyArray<ParsedFile>,
  viewer: NearbyHighlightViewer | undefined,
  state: NearbyHighlightState,
) => {
  const sourceKey = context.item.fileDiff?.cacheKey ?? context.item.id

  if (phase === "unmount" || context.item.collapsed === true) {
    state.walked.delete(sourceKey)

    return
  }

  if (context.type !== "diff" || viewer === undefined) return

  if (phase === "update" && state.walked.has(sourceKey)) return

  const bottom = context.top + context.height + (viewer.getContainerElement()?.clientHeight ?? 0)

  for (let index = context.index + 1; index < files.length; index++) {
    const next = files[index]

    if (next === undefined) break

    const top = viewer.getTopForItem(next.file.path)

    if (top === undefined || top >= bottom) break

    if (next.placeholder !== null || viewer.getItem(next.file.path)?.collapsed === true) continue

    const key = fileKey(next)

    if (state.primed.has(key)) continue

    state.primed.add(key)
    void context.instance.primeHighlightCache(next.fileDiff)
  }

  state.walked.add(sourceKey)
}
