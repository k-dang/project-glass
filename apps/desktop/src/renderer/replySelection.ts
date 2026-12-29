import type { Quote } from "@glass/contracts"
import { clamp } from "@ui-sdk/core/number"

interface Place {
  readonly text: Text
  readonly offset: number
}

export interface Passage extends Pick<Quote, "rowTurnId" | "text"> {
  readonly reply: Element
  readonly start: Place
  readonly end: Place
  readonly backward: boolean
}

const TOOLBAR_HEIGHT_AND_GAP = 48

const CONTEXT_LENGTH = 60

const REPLY = "[data-agent-reply]"

const BLOCK = "p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote"

const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE

interface Part {
  readonly text: Text
  readonly from: number
  readonly to: number
  readonly written: string
}

const partOf = (range: Range, text: Text): Part => {
  const from = text === range.startContainer ? range.startOffset : 0
  const to = text === range.endContainer ? range.endOffset : text.length

  return { text, from, to, written: text.data.slice(from, to) }
}

const isSelectable = ({ parentElement }: Text) =>
  parentElement !== null && getComputedStyle(parentElement).userSelect !== "none"

function* partsIn(range: Range) {
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
  walker.currentNode = range.startContainer

  let node: Node | null = isText(range.startContainer) ? range.startContainer : walker.nextNode()

  for (; node !== null && range.comparePoint(node, 0) <= 0; node = walker.nextNode()) {
    if (!isText(node) || !range.intersectsNode(node)) continue

    if (isSelectable(node)) yield partOf(range, node)
  }
}

const writtenIn = (range: Range) => {
  let written = ""
  let block: Element | null = null

  for (const { text, written: piece } of partsIn(range)) {
    const own = text.parentElement?.closest(BLOCK) ?? null

    if (block !== null && own !== block) written += " "
    block = own
    written += piece
  }

  return written.replaceAll(/\s+/g, " ")
}

export const surroundingsOf = ({ reply, start, end }: Passage) => {
  const before = document.createRange()
  before.selectNodeContents(reply)
  before.setEnd(start.text, start.offset)

  const after = document.createRange()
  after.selectNodeContents(reply)
  after.setStart(end.text, end.offset)

  return {
    before: writtenIn(before)
      .slice(-CONTEXT_LENGTH)
      .replace(/^[\uDC00-\uDFFF]/, ""),
    after: writtenIn(after)
      .slice(0, CONTEXT_LENGTH)
      .replace(/[\uD800-\uDBFF]$/, ""),
  }
}

export const passageIn = (root: Element, selection: Selection): Passage | null => {
  if (selection.isCollapsed) return null

  let start: Place | null = null
  let end: Place | null = null
  let reply: Element | null = null

  for (const { text, from, to, written } of partsIn(selection.getRangeAt(0))) {
    if (written.trim() === "") continue

    const source = text.parentElement?.closest(REPLY) ?? null

    if (source === null || !root.contains(source) || (reply !== null && source !== reply))
      return null

    reply = source
    start ??= { text, offset: to - written.trimStart().length }
    end = { text, offset: from + written.trimEnd().length }
  }

  const rowTurnId = reply?.closest<HTMLElement>("[data-message-id]")?.dataset.messageId

  if (reply === null || start === null || end === null || rowTurnId === undefined) return null

  return {
    rowTurnId,
    reply,
    text: selection.toString().trim(),
    start,
    end,
    backward: selection.direction === "backward",
  }
}

const isStillThere = ({ start, end }: Passage) =>
  [start, end].every(({ text, offset }) => text.isConnected && offset <= text.length)

export const rangeOf = (passage: Passage) => {
  if (!isStillThere(passage)) return null

  const { start, end } = passage
  const range = document.createRange()
  range.setStart(start.text, start.offset)
  range.setEnd(end.text, end.offset)

  return range
}

export const reselect = (passage: Passage, selection: Selection) => {
  if (!isStillThere(passage)) return false

  const { start, end, backward, text } = passage
  const [from, to] = backward ? [end, start] : [start, end]
  selection.setBaseAndExtent(from.text, from.offset, to.text, to.offset)

  if (selection.toString().trim() === text) return true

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

const toolbarSpot = (
  { first, last }: NonNullable<ReturnType<typeof edgesOf>>,
  { top, bottom }: ReturnType<typeof uncoveredBounds>,
) => {
  if (first.top - TOOLBAR_HEIGHT_AND_GAP >= top) return { side: "top" as const, edge: first }

  return {
    side: last.bottom + TOOLBAR_HEIGHT_AND_GAP <= bottom ? ("bottom" as const) : ("top" as const),
    edge: last,
  }
}

export const toolbarPlace = (passage: Passage, viewport: Element) => {
  const shown = edgesOf(passage)
  const visible = uncoveredBounds(viewport)

  if (shown === null || shown.last.bottom <= visible.top || shown.first.top >= visible.bottom)
    return null

  let lastPlace = new DOMRect()

  const anchor = {
    getBoundingClientRect: () => {
      const edges = edgesOf(passage)

      if (edges === null) return lastPlace

      const bounds = uncoveredBounds(viewport)
      const { edge } = toolbarSpot(edges, bounds)
      const y = clamp(edge.top, bounds.top, bounds.bottom)
      const x = clamp(edges.first.left, bounds.left, bounds.right)
      lastPlace = new DOMRect(x, y, 0, clamp(edge.bottom, bounds.top, bounds.bottom) - y)

      return lastPlace
    },
  }

  return { side: toolbarSpot(shown, visible).side, anchor }
}

const withoutSpace = (text: string) => text.replaceAll(/\s+/g, "")

const findIn = (
  reply: Element,
  { before, text, after }: Pick<Quote, "before" | "text" | "after">,
) => {
  const whole = document.createRange()
  whole.selectNodeContents(reply)

  const places = Array.from(partsIn(whole)).flatMap(({ text: node, written }) =>
    Array.from({ length: written.length }, (_, offset) => ({ text: node, offset })).filter(
      ({ offset }) => /\S/.test(written.charAt(offset)),
    ),
  )

  const written = places.map(({ text: node, offset }) => node.data.charAt(offset)).join("")
  const quoted = withoutSpace(text)
  const leading = withoutSpace(before)
  const trailing = withoutSpace(after)
  const found: Array<{ readonly range: Range; readonly inContext: boolean }> = []

  for (let at = written.indexOf(quoted); at >= 0; at = written.indexOf(quoted, at + 1)) {
    const first = places[at]
    const last = places[at + quoted.length - 1]

    if (first === undefined || last === undefined) break

    const range = document.createRange()
    range.setStart(first.text, first.offset)
    range.setEnd(last.text, last.offset + 1)

    found.push({
      range,
      inContext:
        written.slice(0, at).endsWith(leading) &&
        written.slice(at + quoted.length).startsWith(trailing),
    })
  }

  return found
}

export const findQuote = (
  row: Element,
  quote: Pick<Quote, "before" | "text" | "after">,
): Range | null => {
  const found = Array.from(row.querySelectorAll(REPLY)).flatMap((reply) => findIn(reply, quote))
  const only = found.length === 1 ? found[0] : undefined

  return (found.find(({ inContext }) => inContext) ?? only)?.range ?? null
}
