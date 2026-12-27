import { cn } from "cn"
import {
  type AgentCommand,
  type Image,
  ImageMediaType,
  isNothingUnsent,
  type MessageInput,
  nothingUnsent,
  type SentMessage,
} from "@glass/contracts"
import { Document } from "@tiptap/extension-document"
import { Paragraph } from "@tiptap/extension-paragraph"
import { Text } from "@tiptap/extension-text"
import { Placeholder, UndoRedo } from "@tiptap/extensions"
import { Selection, TextSelection } from "@tiptap/pm/state"
import { type EditorView } from "@tiptap/pm/view"
import { type Content, Editor, EditorContent, type EditorEvents } from "@tiptap/react"
import { DialogTrigger } from "@ui-sdk/react/dialog"
import { createTriggerMenuController } from "@ui-sdk/react/trigger-menu"
import { Predicate } from "effect"
import { ArrowUp, LoaderCircle, Paperclip, Square, X } from "lucide-react"
import {
  memo,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { BorderBeam } from "@/components/border-beam/BorderBeam"
import { InputGroup, InputGroupAddon, InputGroupButton } from "@/components/ui/input-group"
import { Suggestion, Suggestions } from "@/components/ui/suggestion"
import { threadColumn } from "./threadColumn"
import { noCommands, type FileSource } from "./threadsArea"
import { CommandHighlight, useCommandSource } from "./Commands"
import { CHIP, pastedSlice, toContent, Mention, toMessage } from "./composerDocument"
import { createImageViewer, ImageViewer, type ImageViewerController } from "./ImageViewer"
import { imageFiles, imageSrc, readImages } from "./pastedImages"
import { MarkdownStyling } from "./markdownStyling"
import { useMentionSource } from "./Mentions"
import { ComposerPicker } from "./composerPicker"
import { type Problem } from "./problems"
import { ProblemAlert } from "./ProblemAlert"

export const Attachment = memo(function Attachment(props: {
  images: ReadonlyArray<Image>
  index: number
  viewer: ImageViewerController
  className: string
}) {
  const shown = props.images[props.index]

  if (shown === undefined) return null

  const { mediaType, data } = shown
  const number = props.index + 1

  return (
    <DialogTrigger
      controller={props.viewer}
      payload={{
        images: props.images.map((image, at) => ({
          src: imageSrc(image.mediaType, image.data),
          name: `Attachment ${at + 1}`,
        })),
        index: props.index,
      }}
      aria-label={`Open attachment ${number}`}
      className="rounded-lg"
    >
      <img
        src={imageSrc(mediaType, data)}
        alt={`Attachment ${number}`}
        className={props.className}
      />
    </DialogTrigger>
  )
})

const extensions = [
  Document,
  Paragraph,
  Text,
  Mention,
  MarkdownStyling,
  CommandHighlight,
  UndoRedo,
  Placeholder.configure({
    placeholder: ({ editor }) => {
      const { attributes } = editor.options.editorProps

      return Predicate.isFunction(attributes) ? "" : (attributes?.["aria-placeholder"] ?? "")
    },
  }),
]

export type ComposerSuggestion = { label: string; prompt: string }

const lastWord = new RegExp(`(?:${CHIP}|[^\\s${CHIP}]*)\\s*$`)

const takeText = (view: EditorView, data: DataTransfer | null, from: number, to = from) => {
  const text = data?.getData("text/plain") ?? ""

  if (text === "") return false

  const { tr } = view.state
  tr.replaceRange(from, to, pastedSlice(view.state.schema, text))
  view.dispatch(
    tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(to, 1)), -1)).scrollIntoView(),
  )

  return true
}

const deletePreviousWord = (editor: Editor) =>
  editor.commands.first(({ commands, state }) => {
    const { $from, from } = state.selection
    const before = $from.parent.textBetween(0, $from.parentOffset, "", CHIP)
    const wordStart = $from.start() + before.search(lastWord)

    return [
      () => commands.deleteSelection(),
      () => before !== "" && commands.deleteRange({ from: wordStart, to: from }),
      () => commands.joinBackward(),
    ]
  })

const composerEditor = (content: Content) =>
  new Editor({
    extensions,
    content,
    onCreate: ({ editor }) => {
      const { tr, doc } = editor.state
      editor.view.dispatch(tr.setSelection(Selection.atEnd(doc)).setMeta("addToHistory", false))
    },
  })

function useComposerEditor(
  content: () => Content,
  onUpdate: (event: EditorEvents["update"]) => void,
) {
  const [editor, setEditor] = useState<Editor | null>(null)
  const initialContent = useEffectEvent(content)
  const updated = useEffectEvent(onUpdate)

  useLayoutEffect(() => {
    const created = composerEditor(initialContent())
    created.on("update", (event) => updated(event))
    // oxlint-disable-next-line react/set-state-in-effect -- An editor made during render would leak when React discards that render, and it has to show before paint.
    setEditor(created)

    return () => created.destroy()
  }, [])

  return editor
}

type MessageBoxProps = {
  composed: SentMessage
  setComposed: (update: (current: SentMessage) => SentMessage) => void
  label: string
  placeholder: string
  textOnly?: boolean
  holdUntilAccepted?: boolean
  allowEmpty?: boolean
  attachment?: ReactNode
  dock?: ReactNode
  focusOnOpen?: boolean
  blocked: boolean
  problem: Problem | null
  notice?: ReactNode
  send: (message: MessageInput) => Promise<boolean>
  steer: ((message: MessageInput) => Promise<boolean>) | null
  recall: SentMessage | null
  onStop: (() => void) | null
  beam?: boolean
  commands?: ReadonlyArray<AgentCommand>
  fileSource?: FileSource | undefined
  pickers?: ReactNode
  suggestions?: ReadonlyArray<ComposerSuggestion>
  children?: ReactNode
}

export function MessageBox(props: MessageBoxProps) {
  const { setComposed } = props

  const editor = useComposerEditor(
    () => toContent(props.composed.message),
    ({ editor: updated }) => {
      const message = toMessage(updated.state.doc.content)
      setComposed((current) => ({ ...current, message }))
    },
  )

  return editor !== null && <ComposerBox {...props} editor={editor} />
}

type SentBox = "cleared" | "held" | "untouched"

function ComposerBox(props: MessageBoxProps & { editor: Editor }) {
  const { composed, setComposed, editor } = props
  const fileInput = useRef<HTMLInputElement>(null)
  const [viewer] = useState(createImageViewer)
  const [sending, setSending] = useState<SentBox | null>(null)
  const awaiting = sending === "held" || sending === "untouched"
  const blocked = props.blocked || sending !== null

  const mentions = useMentionSource(!props.textOnly, props.fileSource)
  const commands = useCommandSource(editor, props.commands ?? noCommands)
  const [picker] = useState(createTriggerMenuController)
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null)

  const { focusOnOpen = false } = props

  useEffect(() => {
    if (focusOnOpen) editor.commands.focus()
  }, [editor, focusOnOpen])

  useLayoutEffect(() => {
    if (composed.message === toMessage(editor.state.doc.content)) return
    editor
      .chain()
      .setContent(toContent(composed.message), { emitUpdate: false })
      .command(({ tr }) => {
        tr.setSelection(Selection.atEnd(tr.doc)).setMeta("addToHistory", false)

        return true
      })
      .run()
  }, [editor, composed.message])

  const written = (): SentMessage => ({ ...composed, message: toMessage(editor.state.doc.content) })

  const deliver = async (
    box: SentBox,
    sent: SentMessage,
    to: (message: MessageInput) => Promise<boolean>,
  ) => {
    if (blocked) return

    setSending(box)

    if (box === "cleared") setComposed(() => nothingUnsent)

    let accepted = false

    try {
      accepted = await to({ message: sent.message.trim(), images: sent.images })
    } finally {
      setSending(null)

      if (accepted && box === "held") setComposed(() => nothingUnsent)

      if (!accepted && box === "cleared")
        setComposed((current) => (isNothingUnsent(current) ? sent : current))
    }
  }

  const suggest = (prompt: string) =>
    deliver("untouched", { message: prompt, images: [] }, props.send)

  const submit = (to: (message: MessageInput) => Promise<boolean>) => {
    const sent = written()

    if (sent.message.trim() === "" && !props.allowEmpty) return Promise.resolve()

    return deliver(props.holdUntilAccepted && to === props.send ? "held" : "cleared", sent, to)
  }

  const addImages = (files: Iterable<File>) =>
    void readImages(files).then((images) => {
      if (images.length > 0)
        setComposed((current) => ({ ...current, images: [...current.images, ...images] }))
    })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return false

    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault()

      editor.commands.splitBlock()
    } else if (event.key === "Enter") {
      event.preventDefault()
      const steer = event.metaKey || event.ctrlKey ? props.steer : null
      void submit(steer ?? props.send)
    } else if (event.key === "ArrowUp" && isNothingUnsent(written()) && props.recall !== null) {
      event.preventDefault()
      const { recall } = props
      setComposed(() => recall)
    } else if (
      event.key.toLowerCase() === "w" &&
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      event.preventDefault()
      deletePreviousWord(editor)
    } else return false

    return true
  }

  const takeImages = (data: DataTransfer | null) => {
    const files = imageFiles(data)

    if (props.textOnly || files.length === 0) return false
    addImages(files)

    return true
  }

  const onPaste = (view: EditorView, { clipboardData }: ClipboardEvent) => {
    const { from, to } = view.state.selection

    return takeImages(clipboardData) || takeText(view, clipboardData, from, to)
  }

  const onDrop = (view: EditorView, event: DragEvent, moved: boolean) => {
    const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos

    const taken =
      takeImages(event.dataTransfer) ||
      (!moved && at !== undefined && takeText(view, event.dataTransfer, at))

    if (taken) {
      event.preventDefault()
      view.focus()
    }

    return taken
  }

  const handlers = useRef({ onKeyDown, onPaste, onDrop })

  useLayoutEffect(() => {
    handlers.current = { onKeyDown, onPaste, onDrop }
  })

  const { label, placeholder } = props

  useLayoutEffect(() => {
    editor.setOptions({
      editable: !awaiting,
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": label,
          "aria-placeholder": placeholder,
          "aria-readonly": String(awaiting),
          "data-slot": "input-group-control",
          class: "max-h-60 w-full flex-1 overflow-y-auto p-3 text-base outline-none md:text-sm",
        },
        handleDOMEvents: {
          keydown: (_view, event) => event.key === "Escape" && picker.isOpen(),
        },
        handleKeyDown: (_view, event) => handlers.current.onKeyDown(event),
        handlePaste: (view, event) => handlers.current.onPaste(view, event),
        handleDrop: (view, event, _slice, moved) => handlers.current.onDrop(view, event, moved),
        clipboardTextSerializer: (slice) => toMessage(slice.content),
      },
    })
  }, [editor, label, placeholder, awaiting, picker])

  return (
    <>
      {props.attachment !== undefined && (
        <div className="px-6 pt-2">
          <div className={cn(threadColumn, "rounded-lg border bg-muted/30 px-3 py-2")}>
            {props.attachment}
          </div>
        </div>
      )}
      <div data-slot="message-box" className="px-6 pt-2 pb-4">
        <div className={cn(threadColumn, "flex flex-col gap-2")}>
          {props.problem !== null && <ProblemAlert problem={props.problem} />}
          {props.notice}
          {props.suggestions !== undefined && props.suggestions.length > 0 && (
            <Suggestions>
              {props.suggestions.map((suggestion) => (
                <Suggestion
                  key={suggestion.label}
                  disabled={blocked}
                  onClick={() => void suggest(suggestion.prompt)}
                >
                  {suggestion.label}
                </Suggestion>
              ))}
            </Suggestions>
          )}
          <div>
            {props.dock}
            <form
              ref={setPickerAnchor}
              onSubmit={(event) => {
                event.preventDefault()
                void submit(props.send)
              }}
            >
              <ComposerPicker
                menu={picker}
                editor={editor}
                sources={[mentions, commands]}
                anchor={pickerAnchor}
              />
              <InputGroup className="has-[[data-slot=input-group-control]:focus-visible]:border-foreground/25 has-[[data-slot=input-group-control]:focus-visible]:ring-0">
                {composed.images.length > 0 && (
                  <InputGroupAddon align="block-start" className="flex-wrap gap-2">
                    {composed.images.map((_image, index) => (
                      <span key={index} className="relative">
                        <Attachment
                          images={composed.images}
                          index={index}
                          viewer={viewer}
                          className="size-14 rounded-md border object-cover"
                        />
                        <InputGroupButton
                          size="icon-xs"
                          variant="secondary"
                          className="absolute -top-1.5 -right-1.5 rounded-full"
                          aria-label={`Remove attachment ${index + 1}`}
                          onClick={() =>
                            setComposed((current) => ({
                              ...current,
                              images: current.images.filter((_, at) => at !== index),
                            }))
                          }
                        >
                          <X />
                        </InputGroupButton>
                      </span>
                    ))}
                    <ImageViewer controller={viewer} />
                  </InputGroupAddon>
                )}
                <EditorContent editor={editor} className="w-full min-w-0" />
                <InputGroupAddon align="block-end" className="min-w-0 items-end gap-1">
                  {!props.textOnly && (
                    <>
                      <input
                        ref={fileInput}
                        type="file"
                        accept={ImageMediaType.literals.join(",")}
                        multiple
                        hidden
                        onChange={(event) => {
                          addImages(event.currentTarget.files ?? [])
                          event.currentTarget.value = ""
                          editor.commands.focus()
                        }}
                      />
                      <InputGroupButton
                        size="icon-sm"
                        className="text-muted-foreground"
                        aria-label="Attach images"
                        disabled={awaiting}
                        onClick={() => fileInput.current?.click()}
                      >
                        <Paperclip />
                      </InputGroupButton>
                    </>
                  )}
                  <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1 [&>button]:min-w-0">
                    {props.pickers}
                  </div>
                  <div className="ml-auto flex shrink-0 gap-1">
                    {props.onStop !== null && (
                      <InputGroupButton
                        size="icon-sm"
                        variant="secondary"
                        className="rounded-full"
                        aria-label="Stop"
                        onClick={props.onStop}
                      >
                        <Square className="fill-current" />
                      </InputGroupButton>
                    )}
                    <InputGroupButton
                      type="submit"
                      size="icon-sm"
                      variant="default"
                      className="rounded-full"
                      disabled={blocked || (composed.message.trim() === "" && !props.allowEmpty)}
                      aria-label="Send"
                      aria-busy={awaiting}
                    >
                      {awaiting ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}
                    </InputGroupButton>
                  </div>
                </InputGroupAddon>
                {props.beam === true && <BorderBeam />}
              </InputGroup>
            </form>
          </div>
          {props.children}
        </div>
      </div>
    </>
  )
}
