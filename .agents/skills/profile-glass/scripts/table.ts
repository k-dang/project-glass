export const table = (
  header: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  { textLast = false }: { readonly textLast?: boolean } = {},
) => {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)),
  )

  const line = (cells: ReadonlyArray<string>) =>
    cells
      .map((cell, column) =>
        textLast && column === cells.length - 1 ? cell : cell.padStart(widths[column] ?? 0),
      )
      .join("  ")

  return [line(header), ...rows.map(line)]
}

export const percent = (fraction: number) => `${(fraction * 100).toFixed(0)}%`

export const shown = (value: number) =>
  Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1)

export const MiB = 1024 * 1024

export const mib = (bytes: number | null) =>
  bytes === null ? "-" : `${(bytes / MiB).toFixed(1)} MiB`
