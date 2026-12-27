import { useAtomSet } from "@effect/atom-react"
import type { Quote } from "@glass/contracts"
import { Atom } from "effect/reactivity"
import { useEffect, useEffectEvent } from "react"
import { useMessageScroller } from "@/components/ui/message-scroller"
import { toast } from "@/components/ui/toast"
import { findQuote } from "./replySelection"
import { useThreadAtoms } from "./thread"

const FRAMES_TO_RENDER = 30

const FRAMES_TO_SETTLE = 60

const STEADY_FRAMES = 5

const HIGHLIGHT_MS = 2600

const HIGHLIGHT = "quote-source"

export const soughtQuoteAtom = Atom.family((_threadId: string) =>
  Atom.make<Quote | null>(null).pipe(Atom.keepAlive),
)

const openFoldsAround = (range: Range, row: Element) => {
  for (
    let element = range.startContainer.parentElement;
    element !== null && element !== row;
    element = element.parentElement
  )
    if (element.hidden) element.dispatchEvent(new Event("beforematch", { bubbles: true }))
}

const highlight = (range: Range) => {
  if (globalThis.Highlight === undefined) return

  const shown = new Highlight(range)
  CSS.highlights.set(HIGHLIGHT, shown)

  const fade = range.startContainer.parentElement
    ?.closest("[data-agent-reply]")
    ?.animate(
      [
        { "--quote-source": "100%" },
        { "--quote-source": "100%", offset: 0.7 },
        { "--quote-source": "0%" },
      ],
      HIGHLIGHT_MS,
    )

  fade?.addEventListener("finish", () => {
    if (CSS.highlights.get(HIGHLIGHT) === shown) CSS.highlights.delete(HIGHLIGHT)
  })
}

const placeInView = (range: Range, viewport: Element) => {
  const { top, height } = viewport.getBoundingClientRect()
  const from = viewport.scrollTop
  viewport.scrollTop += range.getBoundingClientRect().top - top - Math.min(120, height / 3)

  return Math.abs(viewport.scrollTop - from) <= 1
}

export function QuoteReveal(props: {
  quote: Quote
  rowId: string | null
  earlierTurns: number
  onShowEarlier: () => void
}) {
  const { quote, rowId, onShowEarlier } = props
  const seek = useAtomSet(soughtQuoteAtom(useThreadAtoms().composerKey))
  const { scrollToMessage } = useMessageScroller()
  const canLoadMore = props.earlierTurns > 0

  const finish = useEffectEvent((missing: string | null) => {
    if (missing !== null) toast({ type: "warning", title: missing })
    seek(null)
  })

  useEffect(() => {
    if (rowId === null) {
      if (canLoadMore) onShowEarlier()
      else finish("The reply this quote came from is no longer in this Thread")

      return undefined
    }

    scrollToMessage(rowId)

    let frame = 0
    let frames = 0
    let steady = 0
    let range: Range | null = null

    const step = () => {
      frames += 1

      const row = Array.from(document.querySelectorAll<HTMLElement>("[data-message-id]")).find(
        (element) => element.dataset.messageId === rowId && element.checkVisibility(),
      )

      if (row !== undefined && range?.startContainer.isConnected !== true) {
        range = findQuote(row, quote)

        if (range !== null) openFoldsAround(range, row)
      }

      const viewport = row?.closest("[data-slot=message-scroller-viewport]")

      if (range === null || !viewport) {
        if (frames < FRAMES_TO_RENDER) frame = requestAnimationFrame(step)
        else finish("Couldn't find the quoted text in this reply")

        return
      }

      steady = placeInView(range, viewport) ? steady + 1 : 0

      if (steady < STEADY_FRAMES && frames < FRAMES_TO_SETTLE) {
        frame = requestAnimationFrame(step)

        return
      }

      highlight(range)
      finish(null)
    }

    frame = requestAnimationFrame(step)

    return () => cancelAnimationFrame(frame)
  }, [quote, rowId, canLoadMore, onShowEarlier, scrollToMessage])

  return null
}
