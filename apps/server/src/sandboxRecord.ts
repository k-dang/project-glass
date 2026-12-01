import { GoneReach } from "@glass/contracts"
import { DateTime, Match, Predicate, Schema } from "effect"

const sandboxFields = { state: Schema.Json, token: Schema.String }

const leaseFields = { ...sandboxFields, expiresAt: Schema.optional(Schema.DateTimeUtcFromString) }

export const Building = Schema.TaggedStruct("Building", sandboxFields)

export const Ready = Schema.TaggedStruct("Ready", { ...leaseFields, replacingHost: Schema.Boolean })

export const Gone = Schema.TaggedStruct("Gone", { ...leaseFields, reason: GoneReach })

export type Building = typeof Building.Type

export type Ready = typeof Ready.Type

export type Gone = typeof Gone.Type

export const SandboxRecord = Schema.Union([Building, Ready, Gone])

export type SandboxRecord = typeof SandboxRecord.Type

export const RecordJson = Schema.fromJsonString(SandboxRecord)

type Made = Pick<Building, "state" | "token">

export type RecordEvent =
  | ({ readonly type: "recorded" | "hostStarted" } & Made)
  | { readonly type: "extended"; readonly expiresAt: DateTime.Utc }
  | { readonly type: "replacingHost" | "hostAnswered" | "deleted" }
  | { readonly type: "gone" | "expired"; readonly at: DateTime.Utc }

export const expiresAtOf = (record: SandboxRecord | null) =>
  record === null || Predicate.isTagged(record, "Building") ? undefined : record.expiresAt

const expiredBy = (record: Building | Ready, now: DateTime.Utc) => {
  const expiresAt = expiresAtOf(record)

  return expiresAt !== undefined && DateTime.isLessThanOrEqualTo(expiresAt, now)
}

const built = ({ state, token }: Made) => Building.make({ state, token })

const started = ({ state, token }: Made) => Ready.make({ state, token, replacingHost: false })

const goneAt = (record: Building | Ready, at: DateTime.Utc) =>
  Gone.make({
    state: record.state,
    token: record.token,
    expiresAt: expiresAtOf(record),
    reason: expiredBy(record, at) ? "expired" : "deleted",
  })

const extended = (record: Ready, expiresAt: DateTime.Utc) =>
  record.expiresAt === undefined || DateTime.isGreaterThan(expiresAt, record.expiresAt)
    ? { ...record, expiresAt }
    : record

const replacing = (record: Ready, replacingHost: boolean) =>
  record.replacingHost === replacingHost ? record : { ...record, replacingHost }

const stepMaking = (record: Building | null, event: RecordEvent): SandboxRecord | null =>
  Match.value(event).pipe(
    Match.withReturnType<SandboxRecord | null>(),
    Match.discriminatorsExhaustive("type")({
      recorded: built,
      hostStarted: started,
      extended: () => record,
      replacingHost: () => record,
      hostAnswered: () => record,
      deleted: () => null,
      gone: ({ at }) => (record === null ? null : goneAt(record, at)),
      expired: () => record,
    }),
  )

const stepReady = (record: Ready, event: RecordEvent): SandboxRecord | null =>
  Match.value(event).pipe(
    Match.withReturnType<SandboxRecord | null>(),
    Match.discriminatorsExhaustive("type")({
      recorded: () => record,
      hostStarted: () => record,
      extended: ({ expiresAt }) => extended(record, expiresAt),
      replacingHost: () => replacing(record, true),
      hostAnswered: () => replacing(record, false),
      deleted: () => null,
      gone: ({ at }) => goneAt(record, at),
      expired: ({ at }) => (expiredBy(record, at) ? goneAt(record, at) : record),
    }),
  )

export const stepRecord = (record: SandboxRecord | null, event: RecordEvent) =>
  record === null
    ? stepMaking(null, event)
    : Match.valueTags(record, {
        Building: (building) => stepMaking(building, event),
        Ready: (ready) => stepReady(ready, event),
        Gone: (gone): Gone => gone,
      })
