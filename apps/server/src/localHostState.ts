import { Data, type Effect, Match } from "effect"

export type LocalHost<Attached> = Data.TaggedEnum<{
  NoHost: {}
  Reattached: {
    readonly attached: Attached
    readonly follow: Effect.Effect<void>
    readonly hosted: ReadonlySet<string>
  }
  Following: { readonly attached: Attached; readonly hosted: ReadonlySet<string> }
}>

interface LocalHostDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: LocalHost<this["A"]>
}

const { NoHost, Reattached, Following, $is, $match } = Data.taggedEnum<LocalHostDefinition>()

export type LocalHostEvent<Attached> =
  | {
      readonly type: "reattached"
      readonly attached: Attached
      readonly follow: Effect.Effect<void>
      readonly carriedOn: ReadonlySet<string>
    }
  | { readonly type: "followed" }
  | { readonly type: "launched" | "stopped"; readonly attached: Attached }
  | { readonly type: "hosted" | "unhosted"; readonly threadId: string }

export const noHost = <Attached>(): LocalHost<Attached> => NoHost()

export const attachedOf = <Attached>(host: LocalHost<Attached>): Attached | null =>
  $is("NoHost")(host) ? null : host.attached

export const hostedOn = <Attached>(host: LocalHost<Attached>): ReadonlyArray<string> =>
  $match(host, {
    NoHost: () => [],
    Reattached: ({ hosted }) => [...hosted],
    Following: ({ hosted }) => [...hosted],
  })

export const pendingFollow = <Attached>(host: LocalHost<Attached>): Effect.Effect<void> | null =>
  $match(host, {
    NoHost: () => null,
    Reattached: ({ follow }) => follow,
    Following: () => null,
  })

const withHosted = <Attached>(
  host: LocalHost<Attached>,
  change: (hosted: ReadonlySet<string>) => ReadonlySet<string>,
): LocalHost<Attached> =>
  $match(host, {
    NoHost: () => host,
    Reattached: (reattached) => {
      const hosted = change(reattached.hosted)

      return hosted === reattached.hosted ? host : Reattached({ ...reattached, hosted })
    },
    Following: (following) => {
      const hosted = change(following.hosted)

      return hosted === following.hosted ? host : Following({ ...following, hosted })
    },
  })

const adding = (threadId: string) => (hosted: ReadonlySet<string>) =>
  hosted.has(threadId) ? hosted : new Set(hosted).add(threadId)

const removing = (threadId: string) => (hosted: ReadonlySet<string>) => {
  if (!hosted.has(threadId)) return hosted

  const left = new Set(hosted)
  left.delete(threadId)

  return left
}

export const stepLocalHost = <Attached>(
  host: LocalHost<Attached>,
  event: LocalHostEvent<Attached>,
): LocalHost<Attached> =>
  Match.value(event).pipe(
    Match.withReturnType<LocalHost<Attached>>(),
    Match.discriminatorsExhaustive("type")({
      reattached: ({ attached, follow, carriedOn }) =>
        attachedOf(host) === null ? Reattached({ attached, follow, hosted: carriedOn }) : host,
      launched: ({ attached }) =>
        attachedOf(host) === null ? Following({ attached, hosted: new Set() }) : host,
      followed: () =>
        $match(host, {
          NoHost: () => host,
          Reattached: ({ attached, hosted }) => Following({ attached, hosted }),
          Following: () => host,
        }),
      hosted: ({ threadId }) => withHosted(host, adding(threadId)),
      unhosted: ({ threadId }) => withHosted(host, removing(threadId)),
      stopped: ({ attached }) => (attachedOf(host) === attached ? NoHost() : host),
    }),
  )
