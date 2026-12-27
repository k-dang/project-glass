import { useAtomSet } from "@effect/atom-react"
import type { Quote } from "@glass/contracts"
import { Atom } from "effect/reactivity"
import { type RefObject, useEffect, useEffectEvent } from "react"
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
  transcript: RefObject<HTMLElement | null>
  rowId: string | null
  canLoadMore: boolean
  onShowEarlier: () => void
}) {
  const { quote, transcript, rowId, canLoadMore, onShowEarlier } = props
  const seek = useAtomSet(soughtQuoteAtom(useThreadAtoms().composerKey))
  const { scrollToMessage } = useMessageScroller()

  const giveUp = useEffectEvent((missing: Quote, title: string) => {
    toast({ type: "warning", title })
    seek((sought) => (sought === missing ? null : sought))
  })

  useEffect(() => {
    if (rowId !== null) return

    if (canLoadMore) onShowEarlier()
    else giveUp(quote, "The reply this quote came from is no longer in this Thread")
  }, [quote, rowId, canLoadMore, onShowEarlier])

  useEffect(() => {
    if (rowId === null) return undefined

    scrollToMessage(rowId)

    let frame = 0
    let frames = 0
    let steady = 0
    let range: Range | null = null

    const step = () => {
      frames += 1

      const row = transcript.current?.querySelector(`[data-message-id="${CSS.escape(rowId)}"]`)

      if (row && range?.startContainer.isConnected !== true) {
        range = findQuote(row, quote)

        if (range !== null) openFoldsAround(range, row)
      }

      const viewport = row?.closest("[data-slot=message-scroller-viewport]")

      if (range === null || !viewport) {
        if (frames < FRAMES_TO_RENDER) frame = requestAnimationFrame(step)
        else giveUp(quote, "Couldn't find the quoted text in this reply")

        return
      }

      steady = placeInView(range, viewport) ? steady + 1 : 0

      if (steady < STEADY_FRAMES && frames < FRAMES_TO_SETTLE) {
        frame = requestAnimationFrame(step)

        return
      }

      highlight(range)
      // WARNING: Keep seeking while the highlight shows. A Thread just opened from its cached transcript soon gets its live one, which can drop the row and load it again.
      setTimeout(() => seek((sought) => (sought === quote ? null : sought)), HIGHLIGHT_MS)
    }

    frame = requestAnimationFrame(step)

    return () => cancelAnimationFrame(frame)
  }, [quote, transcript, rowId, scrollToMessage, seek])

  return null
}
