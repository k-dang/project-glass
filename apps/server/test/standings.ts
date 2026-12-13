import type { GlassRpcs, ThreadStandings } from "@glass/contracts"
import { Predicate, Schema, Stream } from "effect"
import type { RpcClient } from "effect/rpc"

type Client = Pick<RpcClient.FromGroup<typeof GlassRpcs, unknown>, "WatchThreadStandings">

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

const idsWhere = (
  client: Client,
  tags: ReadonlyArray<ThreadStandings[number]["standing"]["_tag"]>,
) =>
  client.WatchThreadStandings().pipe(
    Stream.map((standings) =>
      standings.flatMap(({ threadId, standing }) =>
        tags.includes(standing._tag) ? [threadId] : [],
      ),
    ),
    Stream.changesWith(sameIds),
  )

export const watchSettledIds = (client: Client) => idsWhere(client, ["Settled"])

export const watchWorkingIds = (client: Client) => idsWhere(client, ["Working", "Backgrounded"])

export const watchUnseenTurns = (client: Client) =>
  client
    .WatchThreadStandings()
    .pipe(
      Stream.map((standings) =>
        standings.flatMap(({ threadId, standing }) =>
          Predicate.hasProperty(standing, "unseen") && standing.unseen !== null
            ? [{ threadId, ended: standing.unseen }]
            : [],
        ),
      ),
    )
