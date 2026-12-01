import {
  isPageNote,
  PageEvent,
  PageLocation,
  PageNote,
  type PageMode,
  type PageRect,
  type PageState,
} from "@glass/contracts"
import { PAGE_EVENT_CHANNEL, PAGE_STATE_CHANNEL } from "@glass/contracts/desktop"
import { Option, Schema } from "effect"
import { type Dispatch, useEffect, useEffectEvent, useMemo } from "react"
import { createPortal } from "react-dom"
import { liveBrowserPage, useBrowserPageFrame } from "./browserPages"
import {
  type BrowserPaneEvent,
  type NoteEditor,
  noteEditorOf,
  type PaneNotes,
} from "./browserPaneState"
import { FeedbackEditor, pagePartLabel, withText } from "./FeedbackNotes"
import { useFeedbackNotes, useNoteEditorOpen } from "./useFeedbackNotes"

const decodeEvent = Schema.decodeUnknownOption(PageEvent)

const samePage = Schema.toEquivalence(PageLocation)

const reading: PageMode = { type: "reading" }

const picking: PageMode = { type: "picking" }

const sendState = (view: HTMLWebViewElement, notes: PageState["notes"], mode: PageMode) =>
  void view.send(PAGE_STATE_CHANNEL, { notes, mode } satisfies PageState)

const editorWidth = 320

const gap = 8

export function PageNotes(props: {
  view: HTMLWebViewElement
  threadId: string
  page: PageLocation
  notes: PaneNotes
  dispatch: Dispatch<BrowserPaneEvent>
}) {
  const { view, threadId, page, notes, dispatch } = props
  const store = useFeedbackNotes(threadId)

  const pageNotes = useMemo(
    () => store.notes.filter(isPageNote).filter((note) => samePage(note.page, page)),
    [store.notes, page],
  )

  const parts = useMemo(() => pageNotes.map(({ id, part }) => ({ id, part })), [pageNotes])
  const open = noteEditorOf(notes)

  const gone =
    open?.tag === "editing" && !pageNotes.some(({ id }) => id === open.note.id) ? open.of : null

  const editor = gone === null ? open : null
  const mode = editor?.of ?? (notes.tag === "picking" ? picking : reading)

  useNoteEditorOpen(threadId, "page", editor?.tag === "editing")

  useEffect(() => {
    if (gone !== null) dispatch({ type: "closed", of: gone })
  }, [gone, dispatch])

  useEffect(() => sendState(view, parts, mode), [view, parts, mode])

  useEffect(
    () => () => {
      if (liveBrowserPage(threadId) === view) sendState(view, [], reading)
    },
    [threadId, view],
  )

  const onMessage = useEffectEvent(
    (message: { readonly channel: string; readonly args: ReadonlyArray<unknown> }) => {
      if (message.channel !== PAGE_EVENT_CHANNEL) return

      const received = decodeEvent(message.args[0])

      if (Option.isNone(received)) return

      const event = received.value

      switch (event.type) {
        case "ready":
          dispatch({ type: "loaded" })
          sendState(view, parts, reading)
          break
        case "part":
          dispatch({ type: "chose", pick: event.pick, part: event.part, rect: event.rect })
          break
        case "open": {
          const note = pageNotes.find(({ id }) => id === event.id)

          if (note !== undefined) dispatch({ type: "noteOpened", note, rect: event.rect })
          break
        }

        case "rect":
          dispatch({ type: "moved", of: event.of, rect: event.rect })
          break
        case "escape":
          dispatch({ type: "escaped" })
          break
      }
    },
  )

  useEffect(() => {
    const receive = (message: {
      readonly channel: string
      readonly args: ReadonlyArray<unknown>
    }) => onMessage(message)

    view.addEventListener("ipc-message", receive)

    return () => {
      view.removeEventListener("ipc-message", receive)
    }
  }, [view])

  const frame = useBrowserPageFrame(threadId)

  const save = async (saving: NoteEditor, text: string) => {
    const note =
      saving.tag === "drafting"
        ? new PageNote({ id: crypto.randomUUID(), page, part: saving.part, text })
        : withText(saving.note, text)

    const problem = await store.save(note)

    if (problem === null) dispatch({ type: "closed", of: saving.of })

    return problem
  }

  if (editor === null || frame === null) return null

  return createPortal(
    <div className="pointer-events-none fixed z-20" style={frame}>
      <div className="pointer-events-auto absolute" style={placement(editor.rect, frame)}>
        <FeedbackEditor
          place={pagePartLabel(editor.tag === "drafting" ? editor.part : editor.note.part)}
          about="page"
          olderCode={null}
          saved={editor.tag === "editing"}
          draft={editor.text}
          onDraftChange={(text) => dispatch({ type: "typed", text })}
          onSave={(text) => save(editor, text)}
          onCancel={() => dispatch({ type: "closed", of: editor.of })}
        />
      </div>
    </div>,
    document.body,
  )
}

const placement = (rect: PageRect, area: { readonly width: number; readonly height: number }) => {
  const width = Math.min(editorWidth, area.width - gap * 2)
  const { height } = area
  const left = Math.max(gap, Math.min(rect.left, area.width - width - gap))

  if (rect.bottom + gap <= height * 0.6)
    return { left, width, top: Math.max(gap, rect.bottom + gap) }

  if (rect.top - gap >= height * 0.4) return { left, width, bottom: height - rect.top + gap }

  return { left, width, top: gap }
}
