import { findQuote } from "./replySelection"

const CITED = "cited-passage"

export const keepHighlighted = (row: Element, quote: Parameters<typeof findQuote>[1]) => {
  if (globalThis.Highlight === undefined) return undefined

  const cited = CSS.highlights.get(CITED) ?? new Highlight()
  CSS.highlights.set(CITED, cited)

  let range: Range | null = null
  let shown = ""

  const place = () => {
    if (range?.startContainer.isConnected === true && range.toString() === shown) return

    if (range !== null) cited.delete(range)

    range = findQuote(row, quote)

    if (range === null) return

    shown = range.toString()
    cited.add(range)
  }

  place()

  const rerendered = new MutationObserver(place)
  rerendered.observe(row, { childList: true, characterData: true, subtree: true })

  return () => {
    rerendered.disconnect()

    if (range !== null) cited.delete(range)
  }
}
