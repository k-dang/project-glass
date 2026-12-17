import { MAX_COMPOSER_CHOICES } from "@glass/contracts"
import { type Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { type Editor } from "@tiptap/react"
import {
  type TextEditorAdapter,
  type TriggerDefinition,
  type TriggerRule,
  TriggerMenu,
  TriggerMenuContent,
  TriggerMenuEmpty,
  TriggerMenuItem,
  TriggerMenuList,
  type TriggerMenuController,
  TriggerMenuStatus,
  createTriggerMenuController,
} from "@ui-sdk/react/trigger-menu"
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react"
import { CHIP } from "./composerDocument"

const LONGEST_QUERY = 1000

export interface Range {
  readonly from: number
  readonly to: number
}

export interface Choice {
  readonly key: string
  readonly content: ReactNode
  readonly insert: (editor: Editor, range: Range) => void
}

export interface PickerSource {
  readonly trigger: TriggerRule
  readonly label: string
  readonly opensAt: (doc: ProseMirrorNode, start: number) => boolean
  readonly pending?: (query: string) => string | undefined
  readonly onQuery?: (query: string | null) => void
  readonly choices: (typed: string) => ReadonlyArray<Choice>
}

const textOf = (doc: ProseMirrorNode, from: number, to: number) =>
  doc.textBetween(from, to, "\n", CHIP).padEnd(to - from, "\n")

const listed = (source: PickerSource, query: string) =>
  source.choices(query.toLowerCase()).slice(0, MAX_COMPOSER_CHOICES)

const sourceFor = (sources: ReadonlyArray<PickerSource>, trigger: string | null) =>
  sources.find((source) => source.trigger.char === trigger)

const tiptapAdapter = (editor: Editor, menu: TriggerMenuController) => {
  let sources: ReadonlyArray<PickerSource> = []
  const listeners = new Set<Parameters<TextEditorAdapter["subscribe"]>[0]>()

  // WARNING: ui-sdk's agent bridge can only insert text, so inserting a listed choice's key chooses it.
  const chosen = (value: string) => {
    const match = menu.getMatch()
    const source = match === null ? undefined : sourceFor(sources, match.trigger)

    return match === null || source === undefined
      ? undefined
      : listed(source, match.query).find(({ key }) => key === value)
  }

  const adapter: TextEditorAdapter = {
    get element() {
      return editor.isDestroyed ? undefined : editor.view.dom
    },
    textBefore: (length) => {
      const { $head } = editor.state.selection
      const start = Math.max($head.parentOffset - length, 0)
      const text = $head.parent.textBetween(start, $head.parentOffset, undefined, CHIP)

      return start === 0
        ? { text: `\n${text}`, offset: $head.start() - 1 }
        : { text, offset: $head.start() + start }
    },
    selection: () => {
      const { from, to } = editor.state.selection

      return editor.view.hasFocus() ? { start: from, end: to } : null
    },
    rectAt: (offset) => {
      const { left, top, bottom } = editor.view.coordsAtPos(
        Math.min(offset, editor.state.doc.content.size),
      )

      return { x: left, y: top, width: 0, height: bottom - top }
    },
    replace: ({ start, end }, content) => {
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- This adapter takes no tokens, so ui-sdk only passes text.
      if (typeof content !== "string") return

      const range = { from: start, to: end }
      const choice = chosen(content)

      if (choice === undefined) editor.chain().focus().insertContentAt(range, content).run()
      else choice.insert(editor, range)
    },
    subscribe: (listener) => {
      const onTransaction = ({ transaction }: { transaction: Editor["state"]["tr"] }) => {
        const user = transaction.getMeta("addToHistory") !== false

        transaction.steps.forEach((step, index) => {
          const after = transaction.docs[index + 1] ?? transaction.doc

          step.getMap().forEach((start, end, from, to) =>
            listener({
              type: "input",
              range: { start, end },
              inserted: textOf(after, from, to),
              user,
            }),
          )
        })

        if (transaction.selectionSet && !transaction.docChanged) listener({ type: "selection" })
      }

      const onComposition = (event: CompositionEvent) =>
        listener({
          type: event.type === "compositionstart" ? "compositionstart" : "compositionend",
        })

      const { dom } = editor.view
      listeners.add(listener)
      editor.on("transaction", onTransaction)
      dom.addEventListener("compositionstart", onComposition)
      dom.addEventListener("compositionend", onComposition)

      return () => {
        listeners.delete(listener)
        editor.off("transaction", onTransaction)
        dom.removeEventListener("compositionstart", onComposition)
        dom.removeEventListener("compositionend", onComposition)
      }
    },
    composing: () => editor.view.composing,
  }

  return {
    adapter,
    setSources: (current: ReadonlyArray<PickerSource>) => {
      const changed =
        current.length !== sources.length ||
        current.some((source, index) => source !== sources[index])

      sources = current

      if (!changed) return

      const { head } = editor.state.selection

      // WARNING: ui-sdk matches the trigger only on input, so an empty edit at the caret re-checks it once choices arrive.
      for (const listener of listeners)
        listener({ type: "input", range: { start: head, end: head }, inserted: "", user: true })
    },
  }
}

interface PickerProps {
  readonly editor: Editor
  readonly sources: ReadonlyArray<PickerSource | null>
  readonly anchor: HTMLElement | null
}

const useMounted = (editor: Editor) =>
  useSyncExternalStore(
    useCallback(
      (changed: () => void) => {
        editor.on("mount", changed)
        editor.on("unmount", changed)

        return () => {
          editor.off("mount", changed)
          editor.off("unmount", changed)
        }
      },
      [editor],
    ),
    () => !editor.isDestroyed,
  )

export function ComposerPicker(props: PickerProps) {
  return useMounted(props.editor) && <MountedPicker {...props} />
}

function MountedPicker(props: PickerProps) {
  const { editor } = props
  const sources = props.sources.flatMap((source) => (source === null ? [] : [source]))

  const { menu, adapter, setSources } = useMemo(() => {
    const controller = createTriggerMenuController()

    return { menu: controller, ...tiptapAdapter(editor, controller) }
  }, [editor])

  useLayoutEffect(() => setSources(sources))

  useEffect(() => {
    const key = new PluginKey("composerPickerEscape")

    editor.registerPlugin(
      new Plugin({
        key,
        props: {
          handleDOMEvents: {
            // WARNING: ProseMirror prevents Escape's default, and ui-sdk won't dismiss on a prevented Escape.
            keydown: (_view, event) => event.key === "Escape" && menu.isOpen(),
          },
        },
      }),
    )

    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(key)
    }
  }, [editor, menu])

  const showChoices = (source: PickerSource | undefined, query: string) => {
    const start = menu.getMatch()?.start

    if (start === undefined || source?.opensAt(editor.state.doc, start) !== true) return false

    const typed = query.toLowerCase()
    source.onQuery?.(typed)

    return source.pending?.(typed) !== undefined || listed(source, query).length > 0
  }

  const triggers = sources.map(({ trigger }): TriggerDefinition => ({
    ...trigger,
    maxLength: LONGEST_QUERY,
    filter: false,
  }))

  return (
    <TriggerMenu
      controller={menu}
      editor={adapter}
      triggers={triggers}
      onOpenChange={(open, details) => {
        const source = sourceFor(sources, details.trigger)

        if (open) {
          if (!showChoices(source, menu.getQuery())) details.cancel()
        } else if (menu.getMatch() === null || details.reason !== "input-change") {
          source?.onQuery?.(null)
        }
      }}
      onQueryChange={(query, details) => {
        // WARNING: ui-sdk keeps the menu open while the choices it last saw unmount.
        if (!showChoices(sourceFor(sources, details.trigger), query)) menu.close()
      }}
    >
      <TriggerMenuStatus className="sr-only" />
      <TriggerMenuContent
        side="top"
        align="start"
        sideOffset={8}
        anchor={props.anchor}
        className="z-50 w-(--anchor-width) rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      >
        {({ trigger, query }) => {
          const source = sourceFor(sources, trigger)
          const pending = source?.pending?.(query.toLowerCase())

          return (
            <>
              {pending !== undefined && (
                <TriggerMenuEmpty className="px-2 py-1.5 text-sm text-muted-foreground">
                  {pending}
                </TriggerMenuEmpty>
              )}
              <TriggerMenuList aria-label={source?.label} className="flex flex-col gap-0.5">
                {source !== undefined &&
                  listed(source, query).map((choice) => (
                    <TriggerMenuItem
                      key={choice.key}
                      value={choice.key}
                      onSelect={(_value, details) => details.insert(choice.key)}
                      className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                    >
                      {choice.content}
                    </TriggerMenuItem>
                  ))}
              </TriggerMenuList>
            </>
          )
        }}
      </TriggerMenuContent>
    </TriggerMenu>
  )
}
