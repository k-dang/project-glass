import { MAX_COMPOSER_CHOICES } from "@glass/contracts"
import { type Node as ProseMirrorNode } from "@tiptap/pm/model"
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
  type TriggerMatch,
} from "@ui-sdk/react/trigger-menu"
import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { CHIP } from "./composerDocument"
import { messageStart } from "./Commands"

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
  readonly opensAt?: (doc: ProseMirrorNode, start: number) => boolean
  readonly pending?: (query: string) => string | undefined
  readonly onQuery?: (query: string | null) => void
  readonly choices: (typed: string) => ReadonlyArray<Choice>
}

const textOf = (doc: ProseMirrorNode, from: number, to: number) =>
  doc.textBetween(from, to, "\n", CHIP).padEnd(to - from, "\n")

const tiptapAdapter = (
  editor: Editor,
  menu: TriggerMenuController,
  clearMatch: (match: TriggerMatch) => void,
) => {
  let listed: { match: TriggerMatch; choices: ReadonlyArray<Choice> } | null = null

  const clearPending = () => {
    if (listed && !menu.isOpen()) clearMatch(listed.match)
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
      const match = menu.getMatch()

      const choice =
        menu.isOpen() &&
        match?.start === start &&
        match.end === end &&
        listed?.match.trigger === match.trigger &&
        listed.match.query === match.query
          ? listed.choices.find(({ key }) => key === content)
          : undefined

      if (choice === undefined) editor.chain().focus().insertContentAt(range, content).run()
      else choice.insert(editor, range)
    },
    subscribe: (listener) => {
      const onTransaction = ({ transaction }: { transaction: Editor["state"]["tr"] }) => {
        if (transaction.docChanged || transaction.selectionSet) clearPending()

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

      const recheckCommandAfterInput = (event: Event) => {
        if (!(event instanceof InputEvent) || event.isComposing) return
        const inserted = event.data

        if (!inserted?.startsWith("/")) return
        queueMicrotask(() => {
          if (editor.isDestroyed || !editor.view.hasFocus() || menu.isOpen()) return
          const { doc, selection } = editor.state

          if (selection.empty && messageStart(doc)?.from === selection.from - inserted.length)
            menu.setOpen(true)
        })
      }

      dom.addEventListener("input", recheckCommandAfterInput)
      editor.on("blur", clearPending)
      editor.on("transaction", onTransaction)
      dom.addEventListener("compositionstart", onComposition)
      dom.addEventListener("compositionend", onComposition)

      return () => {
        dom.removeEventListener("input", recheckCommandAfterInput)
        editor.off("blur", clearPending)
        editor.off("transaction", onTransaction)
        dom.removeEventListener("compositionstart", onComposition)
        dom.removeEventListener("compositionend", onComposition)
      }
    },
    composing: () => editor.view.composing,
  }

  return {
    adapter,
    setChoices: (match: TriggerMatch | null, choices: ReadonlyArray<Choice>) => {
      listed = match && { match, choices }
    },
  }
}

interface PickerProps {
  readonly menu: TriggerMenuController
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
  const { editor, menu } = props
  const sources = props.sources.flatMap((source) => (source === null ? [] : [source]))
  const [match, setMatch] = useState<TriggerMatch | null>(null)
  const resumeCommand = useRef(false)

  const { adapter, setChoices } = useMemo(
    () =>
      tiptapAdapter(editor, menu, (stale) =>
        setMatch((current) => (current === stale ? null : current)),
      ),
    [editor, menu, setMatch],
  )

  const sourceFor = (candidate: TriggerMatch | null) =>
    candidate === null
      ? undefined
      : sources.find(
          ({ trigger, opensAt }) =>
            trigger.char === candidate.trigger &&
            (opensAt?.(editor.state.doc, candidate.start) ?? true),
        )

  const menuFor = (candidate: TriggerMatch | null) => {
    const source = sourceFor(candidate)
    const typed = candidate?.query.toLowerCase() ?? ""
    const choices = source?.choices(typed).slice(0, MAX_COMPOSER_CHOICES) ?? []
    const pending = source?.pending?.(typed)

    return { source, typed, choices, pending, open: pending !== undefined || choices.length > 0 }
  }

  const { source, typed, choices, pending, open } = menuFor(match)
  const onQuery = source?.onQuery

  useLayoutEffect(() => setChoices(match, choices))

  useLayoutEffect(() => {
    const onFocus = () => {
      if (resumeCommand.current) menu.setOpen(true)
    }

    editor.on("focus", onFocus)

    return () => {
      editor.off("focus", onFocus)
    }
  }, [editor, menu])

  useLayoutEffect(() => {
    onQuery?.(typed)

    return () => onQuery?.(null)
  }, [onQuery, typed])

  const updateMatch = () => {
    const next = menu.getMatch()
    const valid = sourceFor(next) === undefined ? null : next
    resumeCommand.current = valid?.trigger === "/"
    setMatch(valid)

    return valid
  }

  const triggers = sources.map(({ trigger }): TriggerDefinition => ({
    ...trigger,
    maxLength: LONGEST_QUERY,
    filter: false,
    insert: (item) => item.value,
  }))

  return (
    <TriggerMenu
      controller={menu}
      editor={adapter}
      triggers={triggers}
      open={open}
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) {
          if (!menuFor(updateMatch()).open) details.cancel()

          return
        }

        const { reason } = details

        if (reason !== "outside-press" && reason !== "focus-out" && reason !== "window-blur") {
          resumeCommand.current = false
        }

        setMatch(null)
      }}
      onQueryChange={updateMatch}
    >
      <TriggerMenuStatus className="sr-only" />
      <TriggerMenuContent
        side="top"
        align="start"
        sideOffset={8}
        anchor={props.anchor}
        className="z-50 w-(--anchor-width) rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      >
        {pending !== undefined && (
          <TriggerMenuEmpty className="px-2 py-1.5 text-sm text-muted-foreground">
            {pending}
          </TriggerMenuEmpty>
        )}
        <TriggerMenuList aria-label={source?.label} className="flex flex-col gap-0.5">
          {choices.map((choice) => (
            <TriggerMenuItem
              key={choice.key}
              value={choice.key}
              className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm data-highlighted:bg-accent data-highlighted:text-accent-foreground"
            >
              {choice.content}
            </TriggerMenuItem>
          ))}
        </TriggerMenuList>
      </TriggerMenuContent>
    </TriggerMenu>
  )
}
