import { RegistryContext, useAtomValue } from "@effect/atom-react"
import {
  AgentHarness,
  harnessDefinitions,
  type HarnessStatuses,
  mapMentions,
  type Mention,
  mentionLink,
  quoteInWords,
  replaceMentions,
  type ThreadPlace,
} from "@glass/contracts"
import { Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { FileText, ListTodo } from "lucide-react"
import { Fragment, useContext, useState } from "react"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { CHIP, insertChip } from "./composerDocument"
import { type PickerSource } from "./composerPicker"
import { fileName, folderOf } from "./fileName"
import { MentionChip, mentionLabel } from "./MentionChip"
import { QuoteChip } from "./QuoteChip"
import {
  type FileSource,
  harnessStatusesAtom,
  mentionFilesAtom,
  placeKey,
  unlistedFiles,
  unlistedHarnesses,
} from "./threadsArea"
import { openToDosAtom } from "./toDoList"

export const readableText = (message: string) => replaceMentions(message, mentionLabel)

export const copiedText = (message: string) =>
  replaceMentions(message, (mentioned) => {
    if (mentioned.kind === "quote") return quoteInWords(mentioned)

    return mentioned.kind === "file" ? mentioned.path : mentionLabel(mentioned)
  })

export function MessageText(props: { text: string }) {
  return mapMentions(props.text, {
    text: (text, key) => <Fragment key={key}>{text}</Fragment>,
    mention: (mentioned, key) =>
      mentioned.kind === "quote" ? (
        <QuoteChip key={key} quote={mentioned} />
      ) : (
        <MentionChip key={key} mentioned={mentioned} />
      ),
  })
}

const mentionContent = (mentioned: Mention) => {
  if (mentioned.kind === "model")
    return (
      <>
        <AgentHarnessIcon harness={mentioned.harness} className="size-4" />
        <span className="truncate">{mentioned.name}</span>
        <span className="shrink-0 text-muted-foreground">
          {harnessDefinitions[mentioned.harness].name}
        </span>
      </>
    )

  return mentioned.kind === "toDo" ? (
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
  place: ThreadPlace | undefined,
): PickerSource | null {
  const openToDos = Option.getOrElse(AsyncResult.value(useAtomValue(openToDosAtom)), () => [])

  const watched = useAtomValue(
    enabled && place !== undefined ? harnessStatusesAtom(placeKey(place)) : unlistedHarnesses,
  )

  const harnesses = Option.getOrElse(AsyncResult.value(watched), (): HarnessStatuses => ({}))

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
