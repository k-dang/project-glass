import { plural } from "./plural"

interface Counted {
  readonly additions: number
  readonly deletions: number
}

export const lineCountsOf = (files: ReadonlyArray<Counted>): Counted => ({
  additions: files.reduce((sum, file) => sum + file.additions, 0),
  deletions: files.reduce((sum, file) => sum + file.deletions, 0),
})

export function formatLineCounts({ additions, deletions }: Counted) {
  return {
    added: additions > 0 ? `+${additions}` : null,
    removed: deletions > 0 ? `−${deletions}` : null,
    label: [
      additions > 0 && `${plural(additions, "line")} added`,
      deletions > 0 && `${plural(deletions, "line")} removed`,
    ]
      .filter(Boolean)
      .join(", "),
  }
}

export function LineCounts(props: Counted) {
  const { added, removed, label } = formatLineCounts(props)

  if (!label) return null

  return (
    <span className="flex shrink-0 gap-1 font-mono text-2xs">
      {added && (
        <span aria-hidden className="status-label text-added">
          {added}
        </span>
      )}
      {removed && (
        <span aria-hidden className="status-label text-deleted">
          {removed}
        </span>
      )}
      <span className="sr-only">{label}</span>
    </span>
  )
}
