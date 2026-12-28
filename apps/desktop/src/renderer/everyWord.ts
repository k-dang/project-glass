import type { ListFilter } from "@ui-sdk/react/command"

export const everyWord: ListFilter = (item, query) => {
  const text = [item.label, ...(item.keywords ?? [])].join(" ").toLowerCase()

  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word))
}
