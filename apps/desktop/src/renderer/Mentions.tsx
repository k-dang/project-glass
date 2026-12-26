import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { mapMentions, type Mentioned, mentionLink, replaceMentions } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type Editor } from "@tiptap/react"
import { FileText, ListTodo } from "lucide-react"
import { Fragment, useContext, useState } from "react"
import { CHIP, Mention } from "./composerDocument"
import { type PickerSource, type Range } from "./composerPicker"
import { fileName, folderOf } from "./fileName"
import { MentionChip, mentionLabel } from "./MentionChip"
import { type FileSource, mentionFilesAtom, unlistedFiles } from "./threadsArea"
import { openToDosAtom } from "./toDoList"

export const readableText = (message: string) => replaceMentions(message, mentionLabel)

export function MessageText(props: { text: string }) {
  return mapMentions(props.text, {
    text: (text, key) => <Fragment key={key}>{text}</Fragment>,
    mention: (mentioned, key) => <MentionChip key={key} mentioned={mentioned} />,
  })
}

const insertMention = (editor: Editor, { from, to }: Range, mentioned: Mentioned) => {
  const after = editor.state.doc.resolve(to).nodeAfter
  const spaced = after?.isText === true && /^\s/.test(after.text ?? "")

  editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, [
      { type: Mention.name, attrs: { link: mentionLink(mentioned) } },
      ...(spaced ? [] : [{ type: "text", text: " " }]),
    ])
    .setTextSelection(from + 2)
    .run()
}

const mentionContent = (mentioned: Mentioned) =>
  mentioned.kind === "toDo" ? (
    <>
      <ListTodo aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate">{mentioned.title}</span>
    </>
  ) : (
    <>
      <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="shrink-0">{fileName(mentioned.path)}</span>
      <span className="truncate text-muted-foreground">{folderOf(mentioned.path)}</span>
    </>
  )

export function useMentionSource(
  enabled: boolean,
  source: FileSource | undefined,
): PickerSource | null {
  const openToDos = Option.getOrElse(AsyncResult.value(useAtomValue(openToDosAtom)), () => [])

  const registry = useContext(RegistryContext)
  const [subscribedQuery, setQuery] = useState<string | null>(null)

  const filesAtom = (typed: string | null) =>
    enabled && source !== undefined && typed !== null
      ? mentionFilesAtom({ source, query: typed })
      : unlistedFiles

  const files = useAtomValue(filesAtom(subscribedQuery))

  const filesFor = (typed: string) =>
    typed === subscribedQuery ? files : registry.get(filesAtom(typed))

  return enabled
    ? {
        trigger: { char: "@", pattern: /[^\s@[\]()]/u },
        label: "Mentions",
        opensAt: (doc, start) => /^\s?$/.test(doc.textBetween(start - 1, start, undefined, CHIP)),
        onQuery: setQuery,
        pending: (typed) => (filesFor(typed) === null ? "Searching files…" : undefined),
        choices: (typed) => {
          const mentioned = openToDos
            .filter(({ title }) => title.toLowerCase().includes(typed))
            .map(({ id, title }): Mentioned => ({ kind: "toDo", id, title }))

          for (const path of filesFor(typed) ?? []) mentioned.push({ kind: "file", path })

          return mentioned.map((choice) => ({
            key: mentionLink(choice),
            content: mentionContent(choice),
            insert: (editor, range) => insertMention(editor, range, choice),
          }))
        },
      }
    : null
}
