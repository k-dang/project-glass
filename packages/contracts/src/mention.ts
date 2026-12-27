import type { ToDo } from "./toDo"

export interface Quote {
  readonly threadId: string
  // WARNING: This is the id of any Turn in the transcript row that holds the reply, not always of the Turn that wrote it.
  readonly turnId: string
  readonly before: string
  readonly text: string
  readonly after: string
  readonly comment: string
}

export type Mention =
  | ({ readonly kind: "toDo" } & Pick<ToDo, "id" | "title">)
  | { readonly kind: "file"; readonly path: string }

export type Mentioned = Mention | ({ readonly kind: "quote" } & Quote)

const MENTION_START = String.raw`\]\(glass:\/\/(to-do|file|quote)\/`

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

const quoteMention = ({ threadId, turnId, before, text, after, comment }: Quote) =>
  `[Quote](glass://quote/${[threadId, turnId, before, text, after, comment].map(encodedSegment).join("/")})`

const decoded = (ref: string) => {
  try {
    return decodeURIComponent(ref)
  } catch {
    return undefined
  }
}

const quoteOf = (ref: string): Mentioned | undefined => {
  const [threadId, turnId, before, text, after, comment] = ref.split("/").map(decoded)

  return threadId === undefined ||
    turnId === undefined ||
    before === undefined ||
    !text ||
    after === undefined ||
    comment === undefined
    ? undefined
    : { kind: "quote", threadId, turnId, before, text, after, comment }
}

const parsed = (kind: string, label: string, ref: string): Mentioned | undefined => {
  if (kind === "file") {
    const path = decoded(ref)

    return path === undefined ? undefined : { kind: "file", path }
  }

  if (kind === "quote") return quoteOf(ref)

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

  return mentioned.kind === "toDo" ? toDoMention(mentioned) : fileMention(mentioned.path)
}

export const replaceMentions = (text: string, write: (mentioned: Mentioned) => string) =>
  mapMentions(text, { text: (piece) => piece, mention: write }).join("")

export const pointedAt = (mentioned: Mention) =>
  mentioned.kind === "toDo"
    ? `To-do ${mentioned.id} ("${mentioned.title}")`
    : `the file \`${mentioned.path}\``

export const quoteInWords = ({ text, comment }: Quote) =>
  comment === "" ? `“${text}”` : `“${text}” (comment: ${comment})`

export const plainMessage = (message: string) =>
  replaceMentions(message, (mentioned) =>
    mentioned.kind === "quote" ? quoteInWords(mentioned) : pointedAt(mentioned),
  )

// WARNING: Words taken out of a link can hold another link, so what still reads as one is broken up.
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
