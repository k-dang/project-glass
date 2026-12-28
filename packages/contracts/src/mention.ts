import { Schema } from "effect"
import { AgentHarness } from "./harness"
import type { ToDo } from "./toDo"

export interface Quote {
  readonly threadId: string
  readonly rowTurnId: string
  readonly before: string
  readonly text: string
  readonly after: string
  readonly comment: string
}

export type Mention =
  | ({ readonly kind: "toDo" } & Pick<ToDo, "id" | "title">)
  | { readonly kind: "file"; readonly path: string }
  | {
      readonly kind: "model"
      readonly harness: AgentHarness
      readonly id: string
      readonly name: string
    }

export type Mentioned = Mention | ({ readonly kind: "quote" } & Quote)

const MENTION_START = String.raw`\]\(glass:\/\/(to-do|file|quote|model)\/`

const MENTION = new RegExp(String.raw`\[([^[\]\n]+)${MENTION_START}([^\s()]+)\)`, "g")

const ANY_MENTION_START = new RegExp(MENTION_START, "g")

const linkSafe = (text: string, fallback: string) =>
  text.replaceAll(/[[\]\s]+/g, " ").trim() || fallback

export const toDoMention = ({ id, title }: Pick<ToDo, "id" | "title">) =>
  `[${linkSafe(title, "To-do")}](glass://to-do/${id})`

const encodedSegment = (segment: string) =>
  encodeURIComponent(segment).replaceAll("(", "%28").replaceAll(")", "%29")

export const fileMention = (path: string) =>
  `[${linkSafe(path, "File")}](glass://file/${path.split("/").map(encodedSegment).join("/")})`

export const modelMention = ({
  harness,
  id,
  name,
}: Omit<Extract<Mention, { kind: "model" }>, "kind">) =>
  `[${linkSafe(name, "Model")}](glass://model/${harness}/${encodedSegment(id)})`

const quoteMention = ({ threadId, rowTurnId, before, text, after, comment }: Quote) =>
  `[Quote](glass://quote/${[threadId, rowTurnId, before, text, after, comment].map(encodedSegment).join("/")})`

const decoded = (ref: string) => {
  try {
    return decodeURIComponent(ref)
  } catch {
    return undefined
  }
}

const quoteOf = (ref: string): Mentioned | undefined => {
  const [threadId, rowTurnId, before, text, after, comment] = ref.split("/").map(decoded)

  return threadId === undefined ||
    rowTurnId === undefined ||
    before === undefined ||
    !text ||
    after === undefined ||
    comment === undefined
    ? undefined
    : { kind: "quote", threadId, rowTurnId, before, text, after, comment }
}

const isHarness = Schema.is(AgentHarness)

const modelOf = (name: string, ref: string): Mentioned | undefined => {
  const [harness, id] = ref.split("/").map(decoded)

  return isHarness(harness) && id ? { kind: "model", harness, id, name } : undefined
}

const parsed = (kind: string, label: string, ref: string): Mentioned | undefined => {
  if (kind === "file") {
    const path = decoded(ref)

    return path === undefined ? undefined : { kind: "file", path }
  }

  if (kind === "quote") return quoteOf(ref)

  if (kind === "model") return modelOf(label, ref)

  return /^\d+$/.test(ref) ? { kind: "toDo", id: Number(ref), title: label } : undefined
}

export const mapMentions = <A>(
  text: string,
  write: {
    readonly text: (text: string, key: number) => A
    readonly mention: (mentioned: Mentioned, key: number, link: string) => A
  },
): ReadonlyArray<A> => {
  const pieces: Array<A> = []
  let from = 0

  for (const { 0: link, 1: label = "", 2: kind = "", 3: ref = "", index } of text.matchAll(
    MENTION,
  )) {
    const found = parsed(kind, label, ref)

    if (found === undefined) continue

    if (index > from) pieces.push(write.text(text.slice(from, index), from))
    pieces.push(write.mention(found, index, link))
    from = index + link.length
  }

  if (from < text.length) pieces.push(write.text(text.slice(from), from))

  return pieces
}

export const mentionLink = (mentioned: Mentioned) => {
  if (mentioned.kind === "quote") return quoteMention(mentioned)

  if (mentioned.kind === "model") return modelMention(mentioned)

  return mentioned.kind === "toDo" ? toDoMention(mentioned) : fileMention(mentioned.path)
}

export const replaceMentions = (text: string, write: (mentioned: Mentioned) => string) =>
  mapMentions(text, { text: (piece) => piece, mention: write }).join("")

export const pointedAt = (mentioned: Mention) => {
  if (mentioned.kind === "model")
    return `${mentioned.name} (harness: ${mentioned.harness}, model: ${mentioned.id})`

  return mentioned.kind === "toDo"
    ? `To-do ${mentioned.id} ("${mentioned.title}")`
    : `the file \`${mentioned.path}\``
}

export const quoteInWords = ({ text, comment }: Quote) =>
  comment === "" ? `“${text}”` : `“${text}” (comment: ${comment})`

export const plainMessage = (message: string) =>
  replaceMentions(message, (mentioned) =>
    mentioned.kind === "quote" ? quoteInWords(mentioned) : pointedAt(mentioned),
  )

export const withoutMentions = (message: string) =>
  plainMessage(message).replaceAll(ANY_MENTION_START, "] (glass://$1/")

export const mentionsIn = (text: string): ReadonlyArray<Mentioned> =>
  mapMentions<Mentioned | null>(text, {
    text: () => null,
    mention: (mentioned) => mentioned,
  }).filter((mentioned) => mentioned !== null)

export const mentionedToDoIds = (text: string): ReadonlyArray<number> => [
  ...new Set(
    mentionsIn(text).flatMap((mentioned) => (mentioned.kind === "toDo" ? [mentioned.id] : [])),
  ),
]

export const MAX_COMPOSER_CHOICES = 6
