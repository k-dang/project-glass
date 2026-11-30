import { plural } from "./plural"

interface Counted {
  readonly additions: number
  readonly deletions: number
}

export const lineCountsOf = (files: ReadonlyArray<Counted>): Counted => ({
  additions: files.reduce((sum, file) => sum + file.additions, 0),
  deletions: files.reduce((sum, file) => sum + file.deletions, 0),
})

export function LineCounts(props: Counted) {
  return (
    <span className="flex shrink-0 gap-1 font-mono text-[10px]">
      {props.deletions > 0 && (
        <span aria-hidden className="text-deleted">
          −{props.deletions}
        </span>
      )}
      <span aria-hidden className="text-added">
        +{props.additions}
      </span>
      <span className="sr-only">
        {plural(props.additions, "line")} added
        {props.deletions > 0 && `, ${plural(props.deletions, "line")} removed`}
      </span>
    </span>
  )
}
