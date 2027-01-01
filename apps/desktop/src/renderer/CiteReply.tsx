import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { mentionLink, type Quote } from "@glass/contracts"
import { MessagesSquare, Quote as QuoteIcon } from "lucide-react"
import { type ReactNode, use, useEffect, useEffectEvent, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent } from "@/components/ui/popover"
import { addToUnsent, mountedComposersAtom } from "./composer"
import { InBackground } from "./inBackground"
import { keepHighlighted } from "./citedHighlight"
import { QuoteComment } from "./QuoteComment"
import { type Passage, surroundingsOf } from "./replySelection"
import { type OfferedPassage, useReplySelection } from "./useReplySelection"
import { useShortcuts } from "./useShortcuts"
import { threadAtoms } from "./thread"

type Source = ReturnType<typeof surroundingsOf>

type Step =
  | { readonly tag: "offered" }
  | { readonly tag: "commenting"; readonly draft: string; readonly source: Source }

interface Citing extends OfferedPassage {
  readonly open: boolean
  readonly step: Step
}

const closed = (citing: Citing | null) => (citing?.open ? { ...citing, open: false } : citing)

const offering = (offered: OfferedPassage, current: Citing | null): Citing =>
  current?.open && current.passage === offered.passage && current.side === offered.side
    ? current
    : { ...offered, open: true, step: { tag: "offered" } }

const quoteOf = (
  threadId: string,
  { rowTurnId, text }: Passage,
  { before, after }: Source,
  comment: string,
): Quote => ({ threadId, rowTurnId, before, text, after, comment })

export function CiteReply(props: {
  threadId: string
  enabled: boolean
  onAskInSideChat?: ((quote: Quote) => void) | undefined
  children: ReactNode
}) {
  const { onAskInSideChat } = props
  const registry = use(RegistryContext)
  const atoms = threadAtoms(props.threadId)
  const showsMessage = useAtomValue(mountedComposersAtom(props.threadId)).length > 0
  const background = use(InBackground)
  const root = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [citing, setCiting] = useState<Citing | null>(null)
  const open = props.enabled && citing?.open === true
  const offered = open && citing.step.tag === "offered"
  const commenting = open && citing.step.tag === "commenting"

  const citedPassage = commenting ? citing.passage : null
  const citedSource = commenting ? citing.step.source : null

  useEffect(() => {
    const row = citedPassage?.reply.closest("[data-message-id]")

    if (!row || citedPassage === null || citedSource === null) return undefined

    return keepHighlighted(row, { ...citedSource, text: citedPassage.text })
  }, [citedPassage, citedSource])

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
    setCiting((current) => {
      if (current === null) return null

      const { step, passage } = current
      const source = step.tag === "commenting" ? step.source : surroundingsOf(passage)

      return { ...current, step: { tag: "commenting", draft, source } }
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

  const messageBox = () => registry.get(mountedComposersAtom(props.threadId)).at(-1)

  const cite = (text: string) => {
    if (citing?.step.tag !== "commenting") return undefined

    const composer = messageBox()
    const quote = quoteOf(props.threadId, citing.passage, citing.step.source, text)
    const link = mentionLink({ kind: "quote", ...quote })

    if (composer === undefined) void addToUnsent(registry, atoms, link)
    else composer.insert(link)

    close()

    return composer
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
            align="start"
            sideOffset={6}
            collisionPadding={8}
            initialFocus="none"
            finalFocus={() => messageBox()?.element}
            className={
              citing.step.tag === "offered" ? "w-auto flex-row gap-0.5 p-1 select-none" : "w-80 p-3"
            }
          >
            {citing.step.tag === "offered" ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-keyshortcuts="Control+Shift+C Meta+Shift+C"
                  onClick={() => comment("")}
                >
                  <QuoteIcon data-icon="inline-start" aria-hidden />
                  Cite
                </Button>
                {onAskInSideChat !== undefined && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      const { passage } = citing
                      onAskInSideChat(quoteOf(props.threadId, passage, surroundingsOf(passage), ""))
                      close()
                    }}
                  >
                    <MessagesSquare data-icon="inline-start" aria-hidden />
                    Ask in side chat
                  </Button>
                )}
              </>
            ) : (
              <QuoteComment
                draft={citing.step.draft}
                onDraftChange={comment}
                onSave={cite}
                onSend={showsMessage ? (text) => cite(text)?.send() : null}
                onCancel={close}
              />
            )}
          </PopoverContent>
        )}
      </Popover>
    </div>
  )
}
