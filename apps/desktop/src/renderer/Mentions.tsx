import { RegistryContext, useAtomValue } from "@effect/atom-react"
import {
  AgentHarness,
  harnessDefinitions,
  type HarnessStatuses,
  mapMentions,
  type Mention,
  type Mentioned,
  mentionLink,
  isQuoted,
  quotedInWords,
  replaceMentions,
  type ThreadPlace,
} from "@glass/contracts"
import { Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { cn } from "cn"
import { Fragment, useContext, useState } from "react"
import { CommentChip } from "./CommentChip"
import { CHIP, insertChip } from "./composerDocument"
import { type PickerSource } from "./composerPicker"
import { folderOf } from "./fileName"
import { MentionChip, MentionIcon, mentionLabel } from "./MentionChip"
import { QuoteCard } from "./QuoteChip"
import {
  type FileSource,
  harnessStatusesAtom,
  mentionFilesAtom,
  placeKey,
  unlistedFiles,
} from "./threadsArea"
import { openToDosAtom } from "./toDoList"

export const readableText = (message: string) => replaceMentions(message, mentionLabel)

export const copiedText = (message: string) =>
  replaceMentions(message, (mentioned) => {
    if (isQuoted(mentioned)) return quotedInWords(mentioned)

    return mentioned.kind === "file" ? mentioned.path : mentionLabel(mentioned)
  })

type MessagePiece = Mentioned | { readonly kind: "text"; readonly text: string }

export function MessageText(props: { text: string }) {
  const pieces = mapMentions<MessagePiece>(props.text, {
    text: (text) => ({ kind: "text", text }),
    mention: (mentioned) => mentioned,
  })

  return pieces.map((piece, index) => {
    if (piece.kind === "quote") return <QuoteCard key={index} quote={piece} />

    if (piece.kind === "comment") return <CommentChip key={index} quoted={piece.quoted} />

    if (piece.kind !== "text") return <MentionChip key={index} mentioned={piece} />

    const text = pieces[index - 1]?.kind === "quote" ? piece.text.trimStart() : piece.text

    return (
      <Fragment key={index}>{pieces[index + 1]?.kind === "quote" ? text.trimEnd() : text}</Fragment>
    )
  })
}

const mentionDetail = (mentioned: Mention) => {
  if (mentioned.kind === "file") return folderOf(mentioned.path)

  return mentioned.kind === "model" ? harnessDefinitions[mentioned.harness].name : null
}

const mentionContent = (mentioned: Mention) => {
  const isFile = mentioned.kind === "file"
  const detail = mentionDetail(mentioned)

  return (
    <>
      <MentionIcon
        mentioned={mentioned}
        className={cn("size-4", mentioned.kind !== "model" && "text-muted-foreground")}
      />
      <span className={isFile ? "shrink-0" : "truncate"}>{mentionLabel(mentioned)}</span>
      {detail !== null && (
        <span className={cn("text-muted-foreground", isFile ? "truncate" : "shrink-0")}>
          {detail}
        </span>
      )}
    </>
  )
}

const MODELS_PER_HARNESS = 2

const matchingModels = (statuses: HarnessStatuses, typed: string): ReadonlyArray<Mention> =>
  AgentHarness.literals.flatMap((harness) => {
    const status = statuses[harness]

    if (!Predicate.isTagged(status, "Usable")) return []

    const { defaultModel, models } = status.models

    const offered =
      defaultModel === null || models.some(({ name }) => name === defaultModel.name)
        ? models
        : [defaultModel, ...models]

    return offered
      .filter(({ id, name }) => `${name}\n${id}`.toLowerCase().includes(typed))
      .slice(0, MODELS_PER_HARNESS)
      .map(({ id, name }): Mention => ({ kind: "model", harness, id, name }))
  })

export function useMentionSource(
  enabled: boolean,
  source: FileSource | undefined,
  place: ThreadPlace,
): PickerSource | null {
  const openToDos = Option.getOrElse(AsyncResult.value(useAtomValue(openToDosAtom)), () => [])

  const harnesses = Option.getOrElse(
    AsyncResult.value(useAtomValue(harnessStatusesAtom(placeKey(place)))),
    (): HarnessStatuses => ({}),
  )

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
            .map(({ id, title }): Mention => ({ kind: "toDo", id, title }))

          if (typed !== "") mentioned.push(...matchingModels(harnesses, typed))

          for (const path of filesFor(typed) ?? []) mentioned.push({ kind: "file", path })

          return mentioned.map((choice) => ({
            key: mentionLink(choice),
            content: mentionContent(choice),
            insert: (editor, range) => insertChip(editor, range, mentionLink(choice)),
          }))
        },
      }
    : null
}
