import { Array as Arr, Effect, Option, Schema } from "effect"
import { SqlClient } from "effect/sql"

const MAX_OPTIONS = 4

const MAX_LABEL = 60

const Presented = Schema.Struct({
  threadId: Schema.String,
  doc: Schema.String,
  plan: Schema.Unknown,
  presentedAt: Schema.String,
  changed: Schema.optionalKey(Schema.Array(Schema.String)),
})

const NeedsYou = Schema.Struct({
  what: Schema.String,
  choices: Schema.optionalKey(Schema.Array(Schema.String)),
  presented: Schema.optionalKey(Presented),
})

const PresentedIssue = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  presented: Presented,
})

const decodeNeedsYou = Schema.decodeUnknownEffect(Schema.fromJsonString(NeedsYou))

const decodePresentedIssue = Schema.decodeUnknownOption(Schema.fromJsonString(PresentedIssue))

const Asked = Schema.TaggedStruct("NeedsYou", {
  threadId: Schema.String,
  decision: Schema.Unknown,
  askedAt: Schema.String,
  planDoc: Schema.optionalKey(Schema.String),
  changed: Schema.optionalKey(Schema.Array(Schema.String)),
})

const askedByPlan = ({ threadId, doc, plan, presentedAt, changed }: typeof Presented.Type) =>
  Asked.make({
    threadId,
    decision: plan,
    askedAt: presentedAt,
    planDoc: doc,
    ...(changed !== undefined && { changed }),
  })

const optionOf = (choice: string) =>
  choice.length <= MAX_LABEL
    ? { label: choice }
    : { label: `${choice.slice(0, MAX_LABEL - 1).trimEnd()}…`, why: choice }

const optionsOf = (choices: ReadonlyArray<string>) => {
  const options = Arr.dedupeWith(
    choices.map(optionOf),
    (one, other) => one.label.toLowerCase() === other.label.toLowerCase(),
  )

  return options.length >= 2 && options.length <= MAX_OPTIONS ? { options } : {}
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const issues = yield* sql<{
    readonly leadId: string
    readonly number: number
    readonly standing: string
    readonly changedAt: string
  }>`
    SELECT lead_id AS leadId, number, standing, changed_at AS changedAt
    FROM issue WHERE json_extract(standing, '$._tag') = 'NeedsYou'
  `

  for (const { leadId, number, standing, changedAt } of issues) {
    const { what, choices = [], presented } = yield* decodeNeedsYou(standing)

    const asked =
      presented === undefined
        ? Asked.make({
            threadId: leadId,
            decision: { questions: [{ ask: what, ...optionsOf(choices) }] },
            askedAt: changedAt,
          })
        : askedByPlan(presented)

    yield* sql`
      UPDATE issue SET standing = ${JSON.stringify(asked)}
      WHERE lead_id = ${leadId} AND number = ${number}
    `
  }

  const calls = yield* sql<{
    readonly turnId: string
    readonly position: number
    readonly output: string
  }>`
    SELECT turn_id AS turnId, position, json_extract(part, '$.output') AS output
    FROM thread_turn_part
    WHERE json_extract(part, '$._tag') = 'ToolCall'
      AND json_extract(part, '$.name') = 'present_plan'
      AND json_extract(part, '$.status') = 'done'
  `

  for (const { turnId, position, output } of calls) {
    const found = decodePresentedIssue(output)

    if (Option.isNone(found)) continue

    const { number, title, presented } = found.value
    const planned = JSON.stringify({ number, title, asked: askedByPlan(presented) })

    yield* sql`
      UPDATE thread_turn_part SET part = json_set(part, '$.output', ${planned})
      WHERE turn_id = ${turnId} AND position = ${position}
    `
  }
})
