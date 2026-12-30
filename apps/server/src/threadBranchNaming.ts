import type { Thread, ThreadError, ThreadNotFound } from "@glass/contracts"
import {
  Data,
  Effect,
  Match,
  Option,
  Predicate,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect"
import { boundHostCall } from "./hostControl"
import { ThreadNames } from "./ThreadNames"
import { WriteLock } from "./writeLock"
import { asThreadError, type HostClient } from "./Placement"
import { warn } from "./diagnosticLog"

const choosingLock = WriteLock.keyed("ThreadBranchNaming.choosing")

export const Naming = Schema.TaggedStruct("Naming", {
  placeholder: Schema.NullOr(Schema.String),
  request: Schema.String,
  nameChosen: Schema.optionalKey(Schema.Boolean),
})

export const Renaming = Schema.TaggedStruct("Renaming", {
  placeholder: Schema.String,
  branch: Schema.String,
})

export const Named = Schema.TaggedStruct("Named", {})

export const BranchNaming = Schema.Union([Naming, Renaming, Named])

export type BranchNaming = typeof BranchNaming.Type

export const BranchNamingJson = Schema.fromJsonString(BranchNaming)

export const encodeBranchNaming = Schema.encodeSync(BranchNamingJson)

export type NamingEvent = Data.TaggedEnum<{
  Suggested: { readonly title: string; readonly branch: string }
  NotSuggested: {}
  CheckedOut: { readonly branch: string | null }
}>

export const NamingEvent = Data.taggedEnum<NamingEvent>()

export type BranchChange = Partial<Pick<Thread, "name" | "branch">>

export interface NamingStep {
  readonly naming: BranchNaming
  readonly change: BranchChange
}

const step = (naming: BranchNaming, change: BranchChange = {}): NamingStep => ({ naming, change })

export const nextNaming = (state: BranchNaming, event: NamingEvent): NamingStep =>
  Match.valueTags(state, {
    Naming: (naming) =>
      NamingEvent.$match(event, {
        Suggested: ({ title, branch }) =>
          step(
            naming.placeholder === null
              ? Named.make({})
              : Renaming.make({ placeholder: naming.placeholder, branch }),
            naming.nameChosen ? {} : { name: title },
          ),
        NotSuggested: () => step(Named.make({})),
        CheckedOut: () => step(naming),
      }),
    Renaming: (renaming) =>
      NamingEvent.$match(event, {
        Suggested: () => step(renaming),
        NotSuggested: () => step(renaming),
        CheckedOut: ({ branch }) => step(Named.make({}), { branch }),
      }),
    Named: (named) => step(named),
  })

export const namedByUser = (state: BranchNaming, name: string): NamingStep =>
  step(Predicate.isTagged(state, "Naming") ? { ...state, nameChosen: true } : state, { name })

interface HostedFolder {
  readonly client: HostClient
  readonly folder: string
}

type NamingError = ThreadError | ThreadNotFound

export const threadBranchNaming = Effect.fnUntraced(function* (dependencies: {
  readonly branchLock: Pick<WriteLock<string>, "exclusive">
  readonly current: (threadId: string) => Effect.Effect<BranchNaming, NamingError>
  readonly choose: (threadId: string, suggested: string) => Effect.Effect<string, NamingError>
  readonly preparedHost: (
    threadId: string,
  ) => Effect.Effect<Option.Option<HostedFolder>, NamingError>
  readonly advance: (threadId: string, event: NamingEvent) => Effect.Effect<void, NamingError>
}) {
  const { branchLock, current, choose, preparedHost, advance } = dependencies
  const threadNames = yield* ThreadNames
  const scope = yield* Scope.Scope
  const inFlight = yield* SubscriptionRef.make(0)

  const rename = (threadId: string, { client, folder }: HostedFolder) =>
    branchLock.exclusive(
      threadId,
      Effect.gen(function* () {
        const state = yield* current(threadId)

        if (!Predicate.isTagged(state, "Renaming")) return

        const checkedOut = yield* boundHostCall(
          client.UseBranch({ folder, from: state.placeholder, branch: state.branch }),
        ).pipe(
          Effect.catchTag("HostThreadError", (cause) =>
            warn("Couldn't rename a Thread's branch", cause).pipe(
              Effect.andThen(boundHostCall(client.CurrentBranch({ folder }))),
            ),
          ),
          Effect.mapError(asThreadError),
        )

        yield* advance(threadId, NamingEvent.CheckedOut({ branch: checkedOut }))
      }),
    )

  const suggest = Effect.fnUntraced(function* (
    threadId: string,
    { request, placeholder }: typeof Naming.Type,
  ) {
    const suggested = yield* threadNames.suggest(request)

    const advanceLocked = (event: NamingEvent) =>
      branchLock.exclusive(threadId, advance(threadId, event))

    yield* Option.match(suggested, {
      onNone: () => advanceLocked(NamingEvent.NotSuggested()),
      onSome: ({ title, branch }) => {
        if (placeholder === null) return advanceLocked(NamingEvent.Suggested({ title, branch }))

        return choosingLock.exclusive(
          "choose",
          choose(threadId, branch).pipe(
            Effect.map((chosen) => NamingEvent.Suggested({ title, branch: chosen })),
            Effect.catch((cause) =>
              warn("Couldn't choose a Thread's branch name", cause).pipe(
                Effect.as(NamingEvent.NotSuggested()),
              ),
            ),
            Effect.flatMap(advanceLocked),
          ),
        )
      },
    })
  })

  const begin = SubscriptionRef.update(inFlight, (count) => count + 1)

  const end = SubscriptionRef.update(inFlight, (count) => count - 1)

  const name = (threadId: string) =>
    begin.pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const state = yield* current(threadId)

          if (Predicate.isTagged(state, "Naming")) yield* suggest(threadId, state)

          const host = yield* preparedHost(threadId)

          if (Option.isSome(host)) yield* rename(threadId, host.value)
        }).pipe(
          Effect.catchCause((cause) => warn("Couldn't name a Thread", cause)),
          Effect.ensuring(end),
          Effect.forkIn(scope),
        ),
      ),
      Effect.asVoid,
    )

  const whenIdle = SubscriptionRef.changes(inFlight).pipe(
    Stream.filter((count) => count === 0),
    Stream.runHead,
    Effect.asVoid,
  )

  const whenBusy = SubscriptionRef.changes(inFlight).pipe(
    Stream.filter((count) => count > 0),
    Stream.runHead,
    Effect.asVoid,
  )

  return {
    begin,
    end,
    name,
    rename,
    whenIdle,
    whenBusy,
  }
})
