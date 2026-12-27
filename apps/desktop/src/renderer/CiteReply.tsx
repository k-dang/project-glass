import { ReplyNote } from "@glass/contracts"
import { TextQuote } from "lucide-react"
import { type ReactNode, use, useEffect, useEffectEvent, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent } from "@/components/ui/popover"
import { FeedbackEditor, quoted } from "./FeedbackNotes"
import { InBackground } from "./inBackground"
import {
  isInView,
  type Passage,
  passageAnchor,
  passageIn,
  readableBounds,
  reselect,
  toolbarSide,
} from "./replySelection"
import { useFeedbackNotes } from "./useFeedbackNotes"
import { useShortcuts } from "./useShortcuts"

interface Citing {
  readonly open: boolean
  readonly passage: Passage
  readonly anchor: ReturnType<typeof passageAnchor>
  readonly side: "top" | "bottom"
  readonly comment: string | null
}

const keepsSelection = new Set(["Tab", "Shift", "Control", "Alt", "Meta"])

const closed = (citing: Citing | null) => citing && { ...citing, open: false }

export function CiteReply(props: { threadId: string; enabled: boolean; children: ReactNode }) {
  const store = useFeedbackNotes(props.threadId)
  const listening = !use(InBackground) && props.enabled
  const root = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const pressing = useRef(false)
  const dismissed = useRef(false)
  const [citing, setCiting] = useState<Citing | null>(null)
  const kept = useRef<Passage | null>(null)
  const commenting = citing?.open === true && citing.comment !== null
  const offered = citing?.open === true && citing.comment === null

  const close = () => setCiting(closed)

  const passageOrKept = (transcript: Element) => {
    const selection = document.getSelection()
    const passage = passageIn(transcript, selection)

    if (passage === null && selection?.isCollapsed !== false && kept.current !== null)
      return selection !== null && reselect(kept.current, selection) ? kept.current : null

    return passage
  }

  const readSelection = useEffectEvent(() => {
    if (pressing.current || dismissed.current || commenting || root.current === null) return

    const viewport = root.current.querySelector("[data-slot=message-scroller-viewport]")
    const passage = passageOrKept(root.current)
    const bounds = viewport && readableBounds(viewport)
    kept.current = passage

    const next: Citing | null =
      viewport && bounds && passage && isInView(passage, bounds)
        ? {
            open: true,
            passage,
            anchor: passageAnchor(passage, viewport),
            side: toolbarSide(passage, bounds),
            comment: null,
          }
        : null

    setCiting((current) => next ?? closed(current))
  })

  const comment = () => {
    kept.current = null
    setCiting((current) => current && { ...current, comment: "" })
  }

  const focusToolbar = useEffectEvent((event: KeyboardEvent) => {
    if (
      !offered ||
      event.key !== "Tab" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      popup.current?.contains(document.activeElement)
    )
      return

    event.preventDefault()
    event.stopPropagation()
    popup.current?.querySelector("button")?.focus()
  })

  useShortcuts(
    offered
      ? [
          {
            key: "c",
            mod: true,
            shift: true,
            allowInEditable: true,
            allowInDialog: true,
            run: comment,
          },
        ]
      : [],
  )

  useEffect(() => {
    if (!listening) return undefined

    let frame = 0

    const read = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => readSelection())
    }

    const onSelectionChange = () => {
      dismissed.current = false
      read()
    }

    const onPointerDown = (event: PointerEvent) => {
      if (
        event.button !== 0 ||
        (event.target instanceof Node && popup.current?.contains(event.target))
      )
        return

      pressing.current = true
      kept.current = null
      setCiting((current) => (current?.comment === null ? closed(current) : current))
    }

    const onPointerUp = () => {
      pressing.current = false
      read()
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (!keepsSelection.has(event.key)) kept.current = null

      focusToolbar(event)
    }

    document.addEventListener("selectionchange", onSelectionChange)
    document.addEventListener("pointerdown", onPointerDown, true)
    window.addEventListener("pointerup", onPointerUp)
    window.addEventListener("pointercancel", onPointerUp)
    document.addEventListener("scroll", read, true)
    window.addEventListener("resize", read)
    document.addEventListener("keydown", onKeyDown, true)

    return () => {
      cancelAnimationFrame(frame)
      pressing.current = false
      document.removeEventListener("selectionchange", onSelectionChange)
      document.removeEventListener("pointerdown", onPointerDown, true)
      window.removeEventListener("pointerup", onPointerUp)
      window.removeEventListener("pointercancel", onPointerUp)
      document.removeEventListener("scroll", read, true)
      window.removeEventListener("resize", read)
      document.removeEventListener("keydown", onKeyDown, true)
    }
  }, [listening])

  const cite = async (excerpt: string, text: string) => {
    const problem = await store.save(new ReplyNote({ id: crypto.randomUUID(), excerpt, text }))

    if (problem === null) close()

    return problem
  }

  return (
    <div ref={root} className="contents">
      {props.children}
      <Popover
        open={citing?.open === true && props.enabled}
        dismissible={!citing?.comment}
        onOpenChange={(open, details) => {
          if (open || details.reason === "window-blur") return details.cancel()

          dismissed.current = true
          kept.current = null
          close()
        }}
      >
        {citing !== null && (
          <PopoverContent
            ref={popup}
            aria-label="Selected reply text"
            anchor={citing.anchor}
            side={citing.side}
            sideOffset={6}
            collisionPadding={8}
            initialFocus="none"
            finalFocus={() =>
              root.current
                ?.closest("[data-thread-chat]")
                ?.querySelector<HTMLElement>("[data-slot=message-box] [role=textbox]")
            }
            className={
              citing.comment === null
                ? "w-auto p-1 select-none"
                : "w-80 p-0 *:border-0 *:bg-transparent *:shadow-none"
            }
          >
            {citing.comment === null ? (
              <Button
                variant="ghost"
                size="sm"
                aria-keyshortcuts="Control+Shift+C Meta+Shift+C"
                onClick={comment}
              >
                <TextQuote data-icon="inline-start" aria-hidden />
                Cite
              </Button>
            ) : (
              <FeedbackEditor
                place={quoted(citing.passage.excerpt)}
                about="reply"
                olderCode={null}
                saved={false}
                draft={citing.comment}
                onDraftChange={(draft) =>
                  setCiting((current) => current && { ...current, comment: draft })
                }
                onSave={(text) => cite(citing.passage.excerpt, text)}
                onCancel={close}
              />
            )}
          </PopoverContent>
        )}
      </Popover>
    </div>
  )
}
