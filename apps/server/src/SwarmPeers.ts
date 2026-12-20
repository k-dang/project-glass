import {
  localPlace,
  type PlanEdit,
  type Swarm,
  type SwarmMember,
  type SwarmMessage,
  type SwarmPeer,
  ThreadError,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer } from "effect"
import { createHash } from "node:crypto"
import { SwarmConversation } from "./SwarmConversation"
import { SwarmDelivery } from "./SwarmDelivery"
import { SwarmStore, memberOf, newMember, swarmWork, withMember } from "./SwarmStore"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"
import { offeredModel } from "./threadModels"

export interface PeerCaller {
  readonly threadId: string
  readonly turnId: string
}

const refused = () =>
  new ThreadError({ message: "Only a joined peer can do that in its own Swarm." })

const revisePlan = (current: Swarm, { planVersion, summary, changes }: PlanEdit) =>
  Effect.gen(function* () {
    if (current.planVersion !== planVersion)
      return yield* new ThreadError({
        message: "The plan changed. Read the latest plan and reconcile your edits.",
      })

    if (summary === undefined && !changes)
      return yield* new ThreadError({ message: "Provide a summary or assignment changes." })

    const assignments = { ...current.plan.assignments }
    const seen = new Set<string>()

    for (const { threadId, assignment } of changes ?? []) {
      const member = memberOf(current, threadId)

      if (!member || seen.has(threadId) || (assignment && member.state !== "joined"))
        return yield* new ThreadError({
          message: "Use each owner once and assign work only to joined peers.",
        })
      seen.add(threadId)

      if (!assignment) delete assignments[threadId]
      else {
        if ((assignment.progress === "blocked") !== (assignment.blocker !== null))
          return yield* new ThreadError({ message: "Supply a blocker only for blocked work." })
        assignments[threadId] = assignment
      }
    }

    return {
      ...current,
      plan: { summary: summary ?? current.plan.summary, assignments },
      planVersion: planVersion + 1,
    }
  })

export const reviseFromUser = (
  store: SwarmStore["Service"],
  { id, ...input }: PlanEdit & { id: string },
) =>
  swarmWork
    .exclusive(
      id,
      store.update(id, (current) => revisePlan(current, input)),
    )
    .pipe(Effect.map(({ planVersion }) => ({ planVersion })))

const make = Effect.gen(function* () {
  const store = yield* SwarmStore
  const threads = yield* Threads
  const transcripts = yield* Transcripts
  const conversation = yield* SwarmConversation
  const delivery = yield* SwarmDelivery

  const asPeer = <A>(
    { threadId, turnId }: PeerCaller,
    run: (swarm: Swarm, member: SwarmMember) => Effect.Effect<A, ThreadError>,
    joining = false,
  ) =>
    Effect.gen(function* () {
      const found = yield* store.ofThread(threadId)

      if (!found) return yield* refused()

      return yield* swarmWork.exclusive(
        found.id,
        Effect.gen(function* () {
          const swarm = yield* store.find(found.id)

          if (!swarm.on)
            return yield* new ThreadError({ message: "The user turned this Swarm off." })
          const member = memberOf(swarm, threadId)

          if (!member || (member.state !== "joined" && !(joining && member.state === "invited")))
            return yield* refused()

          if ((yield* transcripts.runningTurn(threadId)) !== turnId)
            return yield* new ThreadError({ message: "That Turn has already ended." })

          return yield* run(swarm, member)
        }),
      )
    })

  const read = (swarm: Swarm, self: string) =>
    conversation.read(swarm.id, self).pipe(Effect.map((messages) => ({ self, swarm, messages })))

  const edit = (
    swarm: Swarm,
    threadId: string,
    change: (current: Swarm) => Effect.Effect<Swarm, ThreadError>,
  ) =>
    store.update(swarm.id, (current) =>
      memberOf(current, threadId)?.state !== memberOf(swarm, threadId)?.state
        ? Effect.fail(refused())
        : change(current),
    )

  const changeMember = (
    swarm: Swarm,
    threadId: string,
    change: Partial<Pick<SwarmMember, "state" | "doing">>,
  ) => edit(swarm, threadId, (current) => Effect.succeed(withMember(current, threadId, change)))

  return {
    read: (caller: PeerCaller) => asPeer(caller, (swarm) => read(swarm, caller.threadId)),
    join: (caller: PeerCaller) =>
      asPeer(
        caller,
        (swarm, member) =>
          (member.state === "joined"
            ? Effect.succeed(swarm)
            : changeMember(swarm, member.threadId, { state: "joined" })
          ).pipe(Effect.flatMap((joined) => read(joined, caller.threadId))),
        true,
      ),
    leave: (caller: PeerCaller) =>
      asPeer(caller, (swarm) =>
        delivery
          .cancel(swarm.id, caller.threadId)
          .pipe(
            Effect.andThen(changeMember(swarm, caller.threadId, { state: "left", doing: null })),
            Effect.asVoid,
          ),
      ),
    doing: (caller: PeerCaller, doing: string | null) =>
      asPeer(caller, (swarm) =>
        changeMember(swarm, caller.threadId, { doing }).pipe(Effect.asVoid),
      ),
    revise: (caller: PeerCaller, input: PlanEdit) =>
      asPeer(caller, (swarm) =>
        edit(swarm, caller.threadId, (current) => revisePlan(current, input)).pipe(
          Effect.map(({ planVersion }) => ({ planVersion })),
        ),
      ),
    recruit: (caller: PeerCaller, proposal: SwarmPeer & { readonly purpose: string }) =>
      asPeer(caller, (swarm) =>
        Effect.gen(function* () {
          yield* offeredModel(yield* threads.models(proposal.harness, localPlace), proposal)

          const invitation = newMember(proposal, swarm.members.length + 1, yield* DateTime.now, {
            invitedBy: caller.threadId,
            purpose: proposal.purpose,
          })

          yield* edit(swarm, caller.threadId, (current) =>
            Effect.succeed({ ...current, members: [...current.members, invitation] }),
          )

          return invitation
        }),
      ),
    post: (
      caller: PeerCaller,
      audience: SwarmMessage["audience"],
      text: string,
      recipient: string | null = null,
    ) =>
      asPeer(caller, (swarm) =>
        Effect.gen(function* () {
          const id = createHash("sha256")
            .update(JSON.stringify([caller.threadId, caller.turnId, audience, text, recipient]))
            .digest("hex")

          const post = {
            planVersion: swarm.planVersion,
            id,
            audience,
            text,
            author: caller.threadId,
            recipient,
            sentAt: yield* DateTime.now,
          }

          return audience === "public"
            ? yield* conversation.post(swarm.id, post)
            : yield* delivery.send(swarm, post)
        }),
      ),
  }
})

export class SwarmPeers extends Context.Service<SwarmPeers, Effect.Success<typeof make>>()(
  "@glass/server/SwarmPeers",
) {
  static readonly layer = Layer.effect(SwarmPeers, make)
}
