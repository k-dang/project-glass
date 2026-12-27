import { ReplyNote } from "@glass/contracts"
import { TextQuote } from "lucide-react"
import { type ReactNode, use, useEffect, useEffectEvent, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent } from "@/components/ui/popover"
import { FeedbackEditor, quoted } from "./FeedbackNotes"
import { InBackground } from "./inBackground"
import { useFeedbackNotes } from "./useFeedbackNotes"
import { type OfferedPassage, useReplySelection } from "./useReplySelection"
import { useShortcuts } from "./useShortcuts"

type Step = { readonly tag: "offered" } | { readonly tag: "commenting"; readonly draft: string }

interface Citing extends OfferedPassage {
  readonly open: boolean
  readonly step: Step
}

const closed = (citing: Citing | null) => (citing?.open ? { ...citing, open: false } : citing)

const offering = (offered: OfferedPassage, current: Citing | null): Citing =>
  current?.open && current.passage === offered.passage && current.side === offered.side
    ? current
    : { ...offered, open: true, step: { tag: "offered" } }

export function CiteReply(props: { threadId: string; enabled: boolean; children: ReactNode }) {
  const store = useFeedbackNotes(props.threadId)
  const background = use(InBackground)
  const root = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [citing, setCiting] = useState<Citing | null>(null)
  const open = props.enabled && citing?.open === true
  const offered = open && citing.step.tag === "offered"
  const commenting = open && citing.step.tag === "commenting"

  const { forget } = useReplySelection({
    root,
    toolbar: popup,
    listening: props.enabled && !background && !commenting,
    onOffer: (passage) =>
      setCiting((current) => (passage === null ? closed(current) : offering(passage, current))),
  })

  const close = () => {
    forget()
    setCiting(closed)
  }

  const comment = (draft: string) =>
    setCiting((current) => current && { ...current, step: { tag: "commenting", draft } })

  useShortcuts(
    offered
      ? [
          {
            key: "c",
            mod: true,
            shift: true,
            allowInEditable: true,
            allowInDialog: true,
            run: () => comment(""),
          },
        ]
      : [],
  )

  const focusToolbar = useEffectEvent((event: KeyboardEvent) => {
    const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey

    if (event.key !== "Tab" || modified || popup.current?.contains(document.activeElement)) return

    event.preventDefault()
    event.stopPropagation()
    popup.current?.querySelector("button")?.focus()
  })

  useEffect(() => {
    if (!offered || background) return undefined

    const onKeyDown = (event: KeyboardEvent) => focusToolbar(event)
    document.addEventListener("keydown", onKeyDown, true)

    return () => document.removeEventListener("keydown", onKeyDown, true)
  }, [offered, background])

  const cite = async (excerpt: string, text: string) => {
    const problem = await store.save(new ReplyNote({ id: crypto.randomUUID(), excerpt, text }))

    if (problem === null) close()

    return problem
  }

  return (
    <div ref={root} className="contents">
      {props.children}
      <Popover
        open={open}
        dismissible={!commenting || citing.step.draft === ""}
        onOpenChange={(next, details) => {
          if (next || details.reason === "window-blur") details.cancel()
          else close()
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
            className={citing.step.tag === "offered" ? "w-auto p-1 select-none" : "w-80 p-0"}
          >
            {citing.step.tag === "offered" ? (
              <Button
                variant="ghost"
                size="sm"
                aria-keyshortcuts="Control+Shift+C Meta+Shift+C"
                onClick={() => comment("")}
              >
                <TextQuote data-icon="inline-start" aria-hidden />
                Cite
              </Button>
            ) : (
              <FeedbackEditor
                className="border-0 bg-transparent shadow-none"
                place={quoted(citing.passage.excerpt)}
                about="reply"
                olderCode={null}
                saved={false}
                draft={citing.step.draft}
                onDraftChange={comment}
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
