export interface Passage {
  readonly excerpt: string
  readonly start: Place
  readonly end: Place
  readonly backward: boolean
}

interface Place {
  readonly text: Text
  readonly offset: number
}

interface Bounds {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
}

const TOOLBAR_ROOM = 48

const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE

const isSelected = (range: Range, text: Text) =>
  range.intersectsNode(text) &&
  text.data
    .slice(
      text === range.startContainer ? range.startOffset : 0,
      text === range.endContainer ? range.endOffset : undefined,
    )
    .trim() !== "" &&
  text.parentElement !== null &&
  getComputedStyle(text.parentElement).userSelect !== "none"

function* selectedTexts(range: Range) {
  const { startContainer, commonAncestorContainer } = range

  if (isText(startContainer) && isSelected(range, startContainer)) yield startContainer

  const walker = document.createTreeWalker(commonAncestorContainer, NodeFilter.SHOW_TEXT)
  walker.currentNode = startContainer

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (range.comparePoint(node, 0) > 0) return

    if (isText(node) && isSelected(range, node)) yield node
  }
}

export const passageIn = (root: Element, selection: Selection | null): Passage | null => {
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null

  const selected = selection.getRangeAt(0)
  let first: Text | null = null
  let last: Text | null = null
  let reply: Element | null = null

  for (const text of selectedTexts(selected)) {
    const source = text.parentElement?.closest("[data-agent-reply]") ?? null

    if (source === null || !root.contains(source) || (reply !== null && source !== reply))
      return null

    reply = source
    first ??= text
    last = text
  }

  const excerpt = selection.toString().trim()

  if (first === null || last === null || excerpt === "") return null

  return {
    excerpt,
    start: { text: first, offset: first === selected.startContainer ? selected.startOffset : 0 },
    end: { text: last, offset: last === selected.endContainer ? selected.endOffset : last.length },
    backward: selection.direction === "backward",
  }
}

const rangeOf = ({ start, end }: Passage) => {
  const stillThere = [start, end].every(
    ({ text, offset }) => text.isConnected && offset <= text.length,
  )

  if (!stillThere) return null

  const range = document.createRange()
  range.setStart(start.text, start.offset)
  range.setEnd(end.text, end.offset)

  return range
}

export const reselect = (passage: Passage, selection: Selection) => {
  const { start, end, backward, excerpt } = passage

  if (rangeOf(passage) === null) return false

  const [from, to] = backward ? [end, start] : [start, end]
  selection.setBaseAndExtent(from.text, from.offset, to.text, to.offset)

  if (selection.toString().trim() === excerpt) return true

  selection.removeAllRanges()

  return false
}

export const readableBounds = (viewport: Element): Bounds => {
  const { top, right, bottom, left } = viewport.getBoundingClientRect()
  const underComposer = Number.parseFloat(getComputedStyle(viewport).scrollPaddingBottom)

  return { top, right, left, bottom: bottom - (underComposer || 0) }
}

export const isInView = (passage: Passage, bounds: Bounds) => {
  const rect = rangeOf(passage)?.getBoundingClientRect()

  return rect !== undefined && rect.bottom > bounds.top && rect.top < bounds.bottom
}

const edgeOf = (passage: Passage) => {
  const lines = Array.from(rangeOf(passage)?.getClientRects() ?? [])

  return passage.backward ? lines[0] : lines.at(-1)
}

export const toolbarSide = (passage: Passage, bounds: Bounds) => {
  const edge = edgeOf(passage)

  if (edge === undefined) return "bottom"

  const fitsAbove = edge.top - TOOLBAR_ROOM >= bounds.top
  const fitsBelow = edge.bottom + TOOLBAR_ROOM <= bounds.bottom

  return passage.backward ? (fitsAbove ? "top" : "bottom") : fitsBelow ? "bottom" : "top"
}

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(value, most))

export const passageAnchor = (passage: Passage, viewport: Element) => {
  let rect = new DOMRect()

  return {
    getBoundingClientRect: () => {
      const edge = edgeOf(passage)

      if (edge === undefined) return rect

      const bounds = readableBounds(viewport)
      const top = clamp(edge.top, bounds.top, bounds.bottom)
      const bottom = clamp(edge.bottom, bounds.top, bounds.bottom)
      const x = clamp(passage.backward ? edge.left : edge.right, bounds.left, bounds.right)
      rect = new DOMRect(x, top, 0, bottom - top)

      return rect
    },
  }
}
