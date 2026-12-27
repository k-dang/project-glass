import { type RefObject, useEffect, useEffectEvent, useRef } from "react"
import { type Passage, passageAnchor, passageIn, reselect, toolbarSide } from "./replySelection"

export interface OfferedPassage {
  readonly passage: Passage
  readonly anchor: ReturnType<typeof passageAnchor>
  readonly side: "top" | "bottom"
}

const keepsSelection = new Set(["Tab", "Shift", "Control", "Alt", "Meta"])

export function useReplySelection(props: {
  root: RefObject<HTMLElement | null>
  toolbar: RefObject<HTMLElement | null>
  listening: boolean
  onOffer: (offered: OfferedPassage | null) => void
}) {
  const { root, toolbar, listening } = props
  const kept = useRef<Passage | null>(null)
  const onOffer = useEffectEvent(props.onOffer)

  useEffect(() => {
    if (!listening) return undefined

    const listeners = new AbortController()
    const { signal } = listeners
    let frame = 0
    let pressing = false

    const onNextFrame = (run: () => void) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(run)
    }

    const offer = () => {
      const passage = kept.current
      const viewport = root.current?.querySelector("[data-slot=message-scroller-viewport]")
      const side = passage && viewport ? toolbarSide(passage, viewport) : null

      onOffer(
        passage && viewport && side
          ? { passage, anchor: passageAnchor(passage, viewport), side }
          : null,
      )
    }

    const selectedPassage = () => {
      const selection = document.getSelection()

      if (root.current === null || selection === null) return null

      if (selection.isCollapsed && kept.current !== null)
        return reselect(kept.current, selection) ? kept.current : null

      return passageIn(root.current, selection)
    }

    const read = () =>
      onNextFrame(() => {
        if (pressing) return

        kept.current = selectedPassage()
        offer()
      })

    const move = () => {
      if (kept.current !== null && !pressing) onNextFrame(offer)
    }

    const onPointerDown = (event: PointerEvent) => {
      const onToolbar = event.target instanceof Node && toolbar.current?.contains(event.target)

      if (event.button !== 0 || onToolbar) return

      pressing = true
      kept.current = null
      onOffer(null)
    }

    const onPointerUp = () => {
      pressing = false
      read()
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (kept.current === null || keepsSelection.has(event.key)) return

      kept.current = null

      if (event.key !== "Escape") read()
    }

    document.addEventListener("selectionchange", read, { signal })
    document.addEventListener("pointerdown", onPointerDown, { signal, capture: true })
    window.addEventListener("pointerup", onPointerUp, { signal })
    window.addEventListener("pointercancel", onPointerUp, { signal })
    document.addEventListener("scroll", move, { signal, capture: true })
    window.addEventListener("resize", move, { signal })
    document.addEventListener("keydown", onKeyDown, { signal, capture: true })

    return () => {
      listeners.abort()
      cancelAnimationFrame(frame)
      kept.current = null
    }
  }, [listening, root, toolbar])

  return {
    forget: () => {
      kept.current = null
    },
  }
}
