import { clamp } from "@ui-sdk/core/number"

// WARNING: Keep each end as a text node and offset. A streaming reply rewrites its text nodes, which collapses a live Range and the user's selection.
interface Place {
  readonly text: Text
  readonly offset: number
}

export interface Passage {
  readonly excerpt: string
  readonly start: Place
  readonly end: Place
  readonly backward: boolean
}

const TOOLBAR_HEIGHT_AND_GAP = 48

const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE

const selectedPart = (range: Range, text: Text) => {
  const from = text === range.startContainer ? range.startOffset : 0
  const to = text === range.endContainer ? range.endOffset : text.length
  const part = text.data.slice(from, to)

  return {
    start: { text, offset: to - part.trimStart().length },
    end: { text, offset: from + part.trimEnd().length },
    blank: part.trim() === "",
  }
}

const isSelectable = ({ parentElement }: Text) =>
  parentElement !== null && getComputedStyle(parentElement).userSelect !== "none"

function* selectedParts(range: Range) {
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
  walker.currentNode = range.startContainer

  let node: Node | null = isText(range.startContainer) ? range.startContainer : walker.nextNode()

  for (; node !== null && range.comparePoint(node, 0) <= 0; node = walker.nextNode()) {
    if (!isText(node) || !range.intersectsNode(node)) continue

    const part = selectedPart(range, node)

    if (!part.blank && isSelectable(node)) yield part
  }
}

export const passageIn = (root: Element, selection: Selection): Passage | null => {
  if (selection.isCollapsed) return null

  let start: Place | null = null
  let end: Place | null = null
  let reply: Element | null = null

  for (const part of selectedParts(selection.getRangeAt(0))) {
    const source = part.start.text.parentElement?.closest("[data-agent-reply]") ?? null

    if (source === null || !root.contains(source) || (reply !== null && source !== reply))
      return null

    reply = source
    start ??= part.start
    end = part.end
  }

  if (start === null || end === null) return null

  return {
    excerpt: selection.toString().trim(),
    start,
    end,
    backward: selection.direction === "backward",
  }
}

const isStillThere = ({ start, end }: Passage) =>
  [start, end].every(({ text, offset }) => text.isConnected && offset <= text.length)

export const reselect = (passage: Passage, selection: Selection) => {
  if (!isStillThere(passage)) return false

  const { start, end, backward, excerpt } = passage
  const [from, to] = backward ? [end, start] : [start, end]
  selection.setBaseAndExtent(from.text, from.offset, to.text, to.offset)

  if (selection.toString().trim() === excerpt) return true

  selection.removeAllRanges()

  return false
}

const characterRect = (text: Text, offset: number) => {
  const range = document.createRange()
  range.setStart(text, offset)
  range.setEnd(text, offset + 1)

  return range.getBoundingClientRect()
}

const edgesOf = (passage: Passage) =>
  isStillThere(passage)
    ? {
        first: characterRect(passage.start.text, passage.start.offset),
        last: characterRect(passage.end.text, passage.end.offset - 1),
      }
    : null

const uncoveredBounds = (viewport: Element) => {
  const { top, right, bottom, left } = viewport.getBoundingClientRect()
  const composerHeight = Number.parseFloat(getComputedStyle(viewport).scrollPaddingBottom) || 0

  return { top, right, left, bottom: bottom - composerHeight }
}

export const toolbarSide = (passage: Passage, viewport: Element) => {
  const edges = edgesOf(passage)
  const bounds = uncoveredBounds(viewport)

  if (edges === null || edges.last.bottom <= bounds.top || edges.first.top >= bounds.bottom)
    return null

  if (passage.backward)
    return edges.first.top - TOOLBAR_HEIGHT_AND_GAP >= bounds.top ? "top" : "bottom"

  return edges.last.bottom + TOOLBAR_HEIGHT_AND_GAP <= bounds.bottom ? "bottom" : "top"
}

export const passageAnchor = (passage: Passage, viewport: Element) => {
  let lastPlace = new DOMRect()

  return {
    getBoundingClientRect: () => {
      const edges = edgesOf(passage)

      if (edges === null) return lastPlace

      const { top, right, bottom, left } = uncoveredBounds(viewport)
      const edge = passage.backward ? edges.first : edges.last
      const y = clamp(edge.top, top, bottom)
      const x = clamp(passage.backward ? edge.left : edge.right, left, right)
      lastPlace = new DOMRect(x, y, 0, clamp(edge.bottom, top, bottom) - y)

      return lastPlace
    },
  }
}
