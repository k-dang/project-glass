import { useAtomSet } from "@effect/atom-react"
import type { Quote } from "@glass/contracts"
import { Data } from "effect"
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

export type Sought = Data.TaggedEnum<{
  Quote: { readonly quote: Quote }
  Plan: { readonly issue: number }
}>

export const Sought = Data.taggedEnum<Sought>()

export const soughtAtom = Atom.family((_threadId: string) =>
  Atom.make<Sought | null>(null).pipe(Atom.keepAlive),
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

const findIn = (row: Element, sought: Sought): Range | HTMLElement | null =>
  Sought.$match(sought, {
    Quote: ({ quote }) => {
      const range = findQuote(row, quote)

      if (range !== null) openFoldsAround(range, row)

      return range
    },
    Plan: ({ issue }) => row.querySelector<HTMLElement>(`[data-live-plan="${issue}"]`),
  })

const isConnected = (found: Range | HTMLElement) =>
  (found instanceof Range ? found.startContainer : found).isConnected

const placeInView = (found: Range | HTMLElement, viewport: Element) => {
  const { top, height } = viewport.getBoundingClientRect()
  const from = viewport.scrollTop
  viewport.scrollTop += found.getBoundingClientRect().top - top - Math.min(120, height / 3)

  return Math.abs(viewport.scrollTop - from) <= 1
}

const missingPlan = "Couldn't find this plan in the chat. Ask the Lead to show it again."

export function Reveal(props: {
  sought: Sought
  transcript: RefObject<HTMLElement | null>
  rowId: string | null
  canLoadMore: boolean
  onShowEarlier: () => void
}) {
  const { sought, transcript, rowId, canLoadMore, onShowEarlier } = props
  const seek = useAtomSet(soughtAtom(useThreadAtoms().composerKey))
  const { scrollToMessage } = useMessageScroller()

  const finish = useEffectEvent((ended: Sought) =>
    seek((current) => (current === ended ? null : current)),
  )

  const giveUp = useEffectEvent((missing: Sought, title: string) => {
    toast({ type: "warning", title })
    finish(missing)
  })

  useEffect(() => {
    if (rowId !== null) return

    if (canLoadMore) onShowEarlier()
    else
      giveUp(
        sought,
        Sought.$match(sought, {
          Quote: () => "The reply this quote came from is no longer in this Thread",
          Plan: () => missingPlan,
        }),
      )
  }, [sought, rowId, canLoadMore, onShowEarlier])

  useEffect(() => {
    if (rowId === null) return undefined

    scrollToMessage(rowId)

    let frame = 0
    let frames = 0
    let steady = 0
    let found: Range | HTMLElement | null = null

    const step = () => {
      frames += 1

      const row = transcript.current?.querySelector(`[data-message-id="${CSS.escape(rowId)}"]`)

      if (row && (found === null || !isConnected(found))) found = findIn(row, sought)

      const viewport = row?.closest("[data-slot=message-scroller-viewport]")

      if (found === null || !viewport) {
        if (frames < FRAMES_TO_RENDER) frame = requestAnimationFrame(step)
        else
          giveUp(
            sought,
            Sought.$match(sought, {
              Quote: () => "Couldn't find the quoted text in this reply",
              Plan: () => missingPlan,
            }),
          )

        return
      }

      steady = placeInView(found, viewport) ? steady + 1 : 0

      if (steady < STEADY_FRAMES && frames < FRAMES_TO_SETTLE) {
        frame = requestAnimationFrame(step)

        return
      }

      if (found instanceof Range) {
        highlight(found)
        setTimeout(() => finish(sought), HIGHLIGHT_MS)
      } else {
        found.focus({ preventScroll: true })
        finish(sought)
      }
    }

    frame = requestAnimationFrame(step)

    return () => cancelAnimationFrame(frame)
  }, [sought, transcript, rowId, scrollToMessage])

  return null
}
