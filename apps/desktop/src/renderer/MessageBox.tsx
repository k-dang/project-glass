import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import {
  type AgentCommand,
  type Image,
  ImageMediaType,
  isNothingUnsent,
  type MessageInput,
  nothingUnsent,
  type SentMessage,
  type ThreadPlace,
} from "@glass/contracts"
import { Document } from "@tiptap/extension-document"
import { Paragraph } from "@tiptap/extension-paragraph"
import { Text } from "@tiptap/extension-text"
import { Placeholder, UndoRedo } from "@tiptap/extensions"
import { Slice } from "@tiptap/pm/model"
import { Selection, TextSelection } from "@tiptap/pm/state"
import { type EditorView } from "@tiptap/pm/view"
import { type Content, Editor, EditorContent, type EditorEvents } from "@tiptap/react"
import { DialogTrigger } from "@ui-sdk/react/dialog"
import { createMenuController } from "@ui-sdk/react/menu"
import { createTriggerMenuController } from "@ui-sdk/react/trigger-menu"
import { Predicate } from "effect"
import { ArrowUp, Paperclip, Square, X } from "lucide-react"
import {
  memo,
  type ReactNode,
  use,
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
import { CommandHighlight, useCommandSources } from "./Commands"
import { mountedComposersAtom } from "./composer"
import {
  CHIP,
  holdsChips,
  insertChip,
  pastedSlice,
  toContent,
  Mention,
  toMessage,
} from "./composerDocument"
import { createImageViewer, ImageViewer, type ImageViewerController } from "./ImageViewer"
import { imageFiles, imageSrc, readImages } from "./pastedImages"
import { MarkdownStyling } from "./markdownStyling"
import { copiedText, useMentionSource } from "./Mentions"
import { ComposerPicker } from "./composerPicker"
import { type Problem } from "./problems"
import { ProblemAlert } from "./ProblemAlert"
import { dropStashed, stashAtom, type StashedMessage, stashMessage } from "./messageStash"
import { StashMenu } from "./StashMenu"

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
        className={cn(
          "cursor-pointer transition-[border-color,filter] duration-100 ease-out hover:border-foreground/40 hover:brightness-110",
          props.className,
        )}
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

const showMessage = (editor: Editor, message: string) => {
  if (message === toMessage(editor.state.doc.content)) return
  editor
    .chain()
    .setContent(toContent(message), { emitUpdate: false })
    .command(({ tr }) => {
      tr.setSelection(Selection.atEnd(tr.doc)).setMeta("addToHistory", false)

      return true
    })
    .run()
}

type MessageBoxProps = {
  composerKey?: string | undefined
  composed: SentMessage
  setComposed: (update: (current: SentMessage) => SentMessage) => void
  label: string
  placeholder: string
  textOnly?: boolean
  allowEmpty?: boolean
  attachment?: ReactNode
  dock?: ReactNode
  focusOnOpen?: boolean
  blocked: boolean
  problem: Problem | null
  notice?: ReactNode
  send: (message: MessageInput) => Promise<boolean>
  steer: ((message: MessageInput) => Promise<boolean>) | null
  sendNextQueued?: (() => void) | undefined
  recall: SentMessage | null
  onStop: (() => void) | null
  beam?: boolean
  commands?: ReadonlyArray<AgentCommand>
  fileSource?: FileSource | undefined
  place: ThreadPlace
  pickers?: ReactNode
  suggestions?: ReadonlyArray<ComposerSuggestion>
  children?: ReactNode
}

export type Writing = Required<
  Pick<
    MessageBoxProps,
    | "composerKey"
    | "composed"
    | "setComposed"
    | "send"
    | "steer"
    | "sendNextQueued"
    | "recall"
    | "commands"
    | "suggestions"
    | "attachment"
    | "textOnly"
    | "allowEmpty"
    | "blocked"
    | "placeholder"
  >
>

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

const joined = (first: SentMessage, second: SentMessage): SentMessage =>
  isNothingUnsent(second)
    ? first
    : {
        message: [first.message, second.message].filter((text) => text !== "").join("\n"),
        images: [...first.images, ...second.images],
      }

function ComposerBox(props: MessageBoxProps & { editor: Editor }) {
  const { composed, setComposed, editor } = props
  const fileInput = useRef<HTMLInputElement>(null)
  const [viewer] = useState(createImageViewer)
  const [sending, setSending] = useState(false)
  const blocked = props.blocked || sending

  const mentions = useMentionSource(!props.textOnly, props.fileSource, props.place)
  const commandSources = useCommandSources(editor, props.commands ?? noCommands)
  const [picker] = useState(createTriggerMenuController)
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null)

  const { focusOnOpen = false } = props

  useEffect(() => {
    if (focusOnOpen) editor.commands.focus()
  }, [editor, focusOnOpen])

  useLayoutEffect(() => {
    let current = true

    queueMicrotask(() => {
      if (current) showMessage(editor, composed.message)
    })

    return () => {
      current = false
    }
  }, [editor, composed.message])

  const written = (): SentMessage => ({ ...composed, message: toMessage(editor.state.doc.content) })

  const clear = () => {
    setComposed(() => nothingUnsent)
    showMessage(editor, nothingUnsent.message)
  }

  const deliver = async (
    sent: SentMessage,
    to: (message: MessageInput) => Promise<boolean>,
  ): Promise<boolean> => {
    setSending(true)

    try {
      return await to({ message: sent.message.trim(), images: sent.images })
    } finally {
      setSending(false)
    }
  }

  const submit = async (to: (message: MessageInput) => Promise<boolean>) => {
    const sent = written()

    if (blocked || (sent.message.trim() === "" && !props.allowEmpty)) return

    clear()

    if (!(await deliver(sent, to))) setComposed((current) => joined(sent, current))
  }

  const { composerKey } = props
  const registry = use(RegistryContext)
  const send = () => void submit(props.send)

  const stash = useAtomValue(stashAtom).filter(
    ({ content }) => !props.textOnly || content.images.length === 0,
  )

  const [stashMenu] = useState(() => createMenuController())

  const restoreStashed = ({ id, content }: StashedMessage) => {
    setComposed((current) => joined(current, content))
    dropStashed(registry, id)
  }

  const stashOrRestore = () => {
    const current = written()

    if (current.message.trim() !== "" || current.images.length > 0) {
      stashMessage(registry, current)
      clear()

      return
    }

    const [newest] = stash

    if (newest === undefined) return

    if (stash.length === 1) restoreStashed(newest)
    else void stashMenu.open({ focus: "first" })
  }

  const sendWritten = useEffectEvent(send)

  useLayoutEffect(() => {
    if (composerKey === undefined) return undefined

    const mounted = {
      element: editor.view.dom,
      insert: (link: string) => {
        const { to } = editor.state.selection
        insertChip(editor, { from: to, to }, link)
      },
      send: () => sendWritten(),
      focus: () => editor.view.focus(),
    }

    const all = mountedComposersAtom(composerKey)
    registry.update(all, (others) => [...others, mounted])

    return () => registry.update(all, (others) => others.filter((other) => other !== mounted))
  }, [editor, registry, composerKey])

  const addImages = (files: Iterable<File>) =>
    void readImages(files).then((images) => {
      if (images.length > 0)
        setComposed((current) => ({ ...current, images: [...current.images, ...images] }))
    })

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing) return false

    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault()

      editor.commands.splitBlock()
    } else if (event.key === "Enter") {
      event.preventDefault()
      const modified = event.metaKey || event.ctrlKey

      if (modified && props.sendNextQueued && isNothingUnsent(written())) {
        if (!blocked) props.sendNextQueued()
      } else void submit((modified ? props.steer : null) ?? props.send)
    } else if (event.key === "ArrowUp" && isNothingUnsent(written()) && props.recall !== null) {
      event.preventDefault()
      const { recall } = props
      setComposed(() => recall)
    } else if (
      event.key.toLowerCase() === "s" &&
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey
    ) {
      event.preventDefault()

      if (!event.repeat) stashOrRestore()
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
  })

  const takeImages = (data: DataTransfer | null) => {
    const files = imageFiles(data)

    if (props.textOnly || files.length === 0) return false
    addImages(files)

    return true
  }

  const onPaste = useEffectEvent((view: EditorView, { clipboardData }: ClipboardEvent) => {
    const { from, to } = view.state.selection

    return (
      takeImages(clipboardData) ||
      (!holdsChips(clipboardData) && takeText(view, clipboardData, from, to))
    )
  })

  const onDrop = useEffectEvent((view: EditorView, event: DragEvent, moved: boolean) => {
    const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos

    const taken =
      takeImages(event.dataTransfer) ||
      (!moved &&
        !holdsChips(event.dataTransfer) &&
        at !== undefined &&
        takeText(view, event.dataTransfer, at))

    if (taken) {
      event.preventDefault()
      view.focus()
    }

    return taken
  })

  const { label, placeholder } = props
  const nothingToSend = composed.message.trim() === "" && !props.allowEmpty
  const showsSend = props.onStop === null || !nothingToSend

  useLayoutEffect(() => {
    editor.setOptions({
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": label,
          "aria-placeholder": placeholder,
          "data-slot": "input-group-control",
          class:
            "max-h-60 min-h-15 w-full flex-1 overflow-y-auto px-4 pt-4 pb-2 text-sm outline-none",
        },
        handleDOMEvents: {
          keydown: (_view, event) => event.key === "Escape" && picker.isOpen(),
        },
        handleKeyDown: (_view, event) => onKeyDown(event),
        handlePaste: (view, event) => onPaste(view, event),
        handleDrop: (view, event, _slice, moved) => onDrop(view, event, moved),
        transformPasted: (slice) => Slice.maxOpen(slice.content),
        clipboardTextSerializer: (slice) => copiedText(toMessage(slice.content)),
      },
    })
  }, [editor, label, placeholder, picker])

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
                  onClick={() =>
                    void deliver({ message: suggestion.prompt, images: [] }, props.send)
                  }
                >
                  {suggestion.label}
                </Suggestion>
              ))}
            </Suggestions>
          )}
          <div>
            {stash.length > 0 && (
              <StashMenu
                stash={stash}
                menu={stashMenu}
                messageBox={() => editor.view.dom}
                onRestore={restoreStashed}
                onDelete={({ id }) => dropStashed(registry, id)}
              />
            )}
            {props.dock}
            <form
              ref={setPickerAnchor}
              onSubmit={(event) => {
                event.preventDefault()
                send()
              }}
            >
              <ComposerPicker
                menu={picker}
                editor={editor}
                sources={[mentions, ...commandSources]}
                anchor={pickerAnchor}
              />
              <InputGroup className="rounded-2xl border-border bg-card dark:bg-card has-[[data-slot=input-group-control]:focus-visible]:border-foreground/25 has-[[data-slot=input-group-control]:focus-visible]:ring-0">
                {composed.images.length > 0 && (
                  <InputGroupAddon align="block-start" className="flex-wrap gap-2 px-4 pt-4 pb-0">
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
                <InputGroupAddon align="block-end" className="min-w-0 items-end gap-1 px-2">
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
                        onClick={() => fileInput.current?.click()}
                      >
                        <Paperclip />
                      </InputGroupButton>
                    </>
                  )}
                  <div className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center justify-end gap-1 [&>button]:min-w-0 [&>button]:text-sm">
                    {props.pickers}
                  </div>
                  <div className="ml-auto flex shrink-0 gap-1">
                    {props.onStop !== null && (
                      <InputGroupButton
                        size="icon-sm"
                        variant={showsSend ? "secondary" : "default"}
                        className={cn(
                          "rounded-full",
                          !showsSend &&
                            "bg-destructive text-background hover:bg-destructive/85 dark:hover:bg-destructive/85",
                        )}
                        aria-label="Stop"
                        onClick={props.onStop}
                      >
                        <Square className="size-3 fill-current" />
                      </InputGroupButton>
                    )}
                    {showsSend && (
                      <InputGroupButton
                        type="submit"
                        size="icon-sm"
                        variant="default"
                        className="rounded-full"
                        disabled={blocked || nothingToSend}
                        aria-label="Send"
                      >
                        <ArrowUp />
                      </InputGroupButton>
                    )}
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
