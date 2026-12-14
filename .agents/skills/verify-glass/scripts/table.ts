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
