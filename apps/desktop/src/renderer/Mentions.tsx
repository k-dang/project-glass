import { useAtomValue } from "@effect/atom-react"
import { mapMentions, type Mentioned, mentionLink, replaceMentions } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type Editor } from "@tiptap/react"
import { FileText, ListTodo } from "lucide-react"
import { Fragment, useState } from "react"
import { CHIP, Mention } from "./composerDocument"
import { type PickerSource, type Range } from "./composerPicker"
import { fileName } from "./fileName"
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

const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0))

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

  const [query, setQuery] = useState<string | null>(null)

  const files = useAtomValue(
    enabled && source !== undefined && query !== null
      ? mentionFilesAtom({ source, query })
      : unlistedFiles,
  )

  return enabled
    ? {
        trigger: { char: "@", pattern: /[^\s@[\]()]/u },
        label: "Mentions",
        opensAt: (doc, start) => /^\s?$/.test(doc.textBetween(start - 1, start, undefined, CHIP)),
        onQuery: setQuery,
        pending: (typed) =>
          source !== undefined && (typed !== query || files === null)
            ? "Searching files…"
            : undefined,
        choices: (typed) => {
          const mentioned = openToDos
            .filter(({ title }) => title.toLowerCase().includes(typed))
            .map(({ id, title }): Mentioned => ({ kind: "toDo", id, title }))

          if (typed === query && files !== null) {
            for (const path of files) mentioned.push({ kind: "file", path })
          }

          return mentioned.map((choice) => ({
            key: mentionLink(choice),
            content: mentionContent(choice),
            insert: (editor, range) => insertMention(editor, range, choice),
          }))
        },
      }
    : null
}
