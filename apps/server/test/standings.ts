import { listValues, type GlassRpcs, type ThreadStanding } from "@glass/contracts"
import { Predicate, Schema, Stream } from "effect"
import type { RpcClient } from "effect/rpc"
import { until } from "./until"

type Client = Pick<RpcClient.FromGroup<typeof GlassRpcs, unknown>, "WatchThreadStandings">

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

const idsWhere = (client: Client, tags: ReadonlyArray<ThreadStanding["_tag"]>) =>
  client.WatchThreadStandings().pipe(
    listValues,
    Stream.map((standings) =>
      standings.flatMap(({ threadId, standing }) =>
        tags.includes(standing._tag) ? [threadId] : [],
      ),
    ),
    Stream.changesWith(sameIds),
  )

export const watchSettledIds = (client: Client) => idsWhere(client, ["Settled"])

export const settledWhen = (client: Client, arrived: (ids: ReadonlyArray<string>) => boolean) =>
  until(watchSettledIds(client), arrived)

export const watchWorkingIds = (client: Client) => idsWhere(client, ["Working", "Backgrounded"])

export const watchUnseenTurns = (client: Client) =>
  client.WatchThreadStandings().pipe(
    listValues,
    Stream.map((standings) =>
      standings.flatMap(({ threadId, standing }) =>
        Predicate.hasProperty(standing, "ended") && standing.ended !== null && standing.unseen
          ? [{ threadId, ended: standing.ended }]
          : [],
      ),
    ),
  )
