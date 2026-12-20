import {
  type AddSwarmMember,
  type AgentModels,
  type SwarmPeer,
  localPlace,
  type NewSwarm,
  type Swarm,
  type SwarmMember,
  ThreadError,
} from "@glass/contracts"
import { Context, DateTime, Effect, FileSystem, Layer } from "effect"
import { createHash } from "node:crypto"
import { relative } from "node:path"
import { gitFailure, listWorktrees, removeWorktree } from "./checkoutGit"
import { warn } from "./diagnosticLog"
import { Git } from "./git"
import { LocalCheckouts } from "./LocalCheckouts"
import { LocalPlacement, worktreeFolder } from "./LocalPlacement"
import { ServerConfig } from "./ServerConfig"
import { SwarmDelivery } from "./SwarmDelivery"
import { SwarmStore, memberOf, newMember, swarmBranch, swarmWork, withMember } from "./SwarmStore"
import { modelFor, offeredModel } from "./threadModels"
import { Threads } from "./Threads"

const resolved = (models: AgentModels, peer: SwarmPeer) => {
  const choice = modelFor(models, peer.model)

  if (!choice || choice.id === "default" || (peer.effort === null && choice.efforts.length > 0))
    return undefined

  return choice.id
}

const withinLimit = (swarm: Swarm) =>
  swarm.recruitment !== "ask" &&
  swarm.recruitment !== "fixed" &&
  swarm.members.filter((m) => m.state === "joined" || m.state === "left" || m.state === "invited")
    .length < swarm.recruitment.limit

const fixed = () =>
  new ThreadError({ message: "This Swarm has a fixed team. No agents can be added." })

const make = Effect.gen(function* () {
  const store = yield* SwarmStore
  const delivery = yield* SwarmDelivery
  const threads = yield* Threads
  const placement = yield* LocalPlacement
  const checkouts = yield* LocalCheckouts
  const git = yield* Git
  const fs = yield* FileSystem.FileSystem
  const config = yield* ServerConfig

  const locate = Effect.fnUntraced(function* (swarm: Swarm) {
    const branch = swarmBranch(swarm.id)
    const folder = worktreeFolder(config.dataDirectory, swarm.repository, branch)

    const exists = yield* fs.exists(folder).pipe(
      Effect.tapError((cause) => warn("Couldn't inspect the Swarm's folder", cause)),
      Effect.mapError(() => new ThreadError({ message: "Couldn't check the Swarm's folder." })),
    )

    if (!exists) return undefined

    const { path } = yield* checkouts
      .get(swarm.repository)
      .pipe(Effect.mapError(({ message }) => new ThreadError({ message })))

    const listed = yield* listWorktrees(git, path).pipe(
      gitFailure("Couldn't list the Local checkout's worktrees."),
    )

    const entry = listed.split("\0\0").find((block) => {
      const [line] = block.split("\0")

      return line?.startsWith("worktree ") && relative(folder, line.slice(9)) === ""
    })

    const ref = "branch refs/heads/"

    const current =
      entry
        ?.split("\0")
        .find((line) => line.startsWith(ref))
        ?.slice(ref.length) ?? null

    if (!entry || (!swarm.prepared && current !== branch))
      return yield* new ThreadError({
        message: "That folder isn't the Swarm's worktree in this Local checkout.",
      })

    return { path, folder, branch: current }
  })

  const prepare = Effect.fnUntraced(function* (swarm: Swarm) {
    const existing = yield* locate(swarm)

    if (swarm.prepared && !existing)
      return yield* new ThreadError({
        message: "The Swarm's worktree is missing. Restore it before retrying.",
      })

    const branch = swarmBranch(swarm.id)

    const worktree =
      existing ??
      (yield* placement.place(swarm.repository, swarm.baseBranch, branch).pipe(
        Effect.map(({ folder }) => ({ folder, branch })),
        Effect.mapError(({ message }) => new ThreadError({ message })),
      ))

    if (!swarm.prepared)
      yield* store.update(swarm.id, (current) => Effect.succeed({ ...current, prepared: true }))

    return worktree
  })

  const launch = Effect.fn("SwarmLaunch.launch")(function* (swarm: Swarm, only?: string) {
    if (!swarm.on) return yield* new ThreadError({ message: "Turn the Swarm on first." })

    const pending = swarm.members.filter(
      (m) =>
        (only === undefined || m.threadId === only) &&
        (m.state === "invited" || m.state === "failed"),
    )

    if (pending.length === 0) return swarm

    for (const m of pending
      .filter((entry) => entry.state === "failed")
      .toSorted((a, b) => Number(!!a.automatic) - Number(!!b.automatic))) {
      swarm = yield* store.update(swarm.id, (current) =>
        Effect.succeed(
          withMember(current, m.threadId, {
            state: m.automatic && !withinLimit(current) ? "proposed" : "invited",
            problem: null,
          }),
        ),
      )
    }

    const reserved = swarm.members.filter(
      (m) => m.state === "invited" && (only === undefined || only === m.threadId),
    )

    if (!reserved.length) return swarm

    const worktree = yield* prepare(swarm).pipe(
      Effect.tapError(({ message }) =>
        Effect.forEach(
          reserved,
          (m) =>
            store.update(swarm.id, (current) =>
              Effect.succeed(
                withMember(current, m.threadId, { state: "failed", problem: message }),
              ),
            ),
          { discard: true, concurrency: 1 },
        ),
      ),
    )

    const admit = Effect.fnUntraced(function* (peer: SwarmMember) {
      const mark = (state: SwarmMember["state"], problem: string | null = null) =>
        store.update(swarm.id, (current) =>
          Effect.succeed(
            memberOf(current, peer.threadId)?.state === "left"
              ? current
              : withMember(current, peer.threadId, { state, problem }),
          ),
        )

      const start = Effect.gen(function* () {
        let member = peer

        if (
          peer.purpose === null &&
          swarm.recruitment !== "ask" &&
          swarm.recruitment !== "fixed" &&
          !peer.resolvedModel
        ) {
          const model = resolved(yield* threads.models(peer.harness, localPlace), peer)

          if (model) {
            member = { ...peer, resolvedModel: model }
            yield* store.update(swarm.id, (current) =>
              Effect.succeed(withMember(current, peer.threadId, { resolvedModel: model })),
            )
          }
        }

        yield* threads.admitPeer(
          swarm,
          member.resolvedModel ? { ...member, model: member.resolvedModel } : member,
          worktree,
        )
      })

      yield* start.pipe(
        Effect.matchEffect({
          onFailure: ({ message }) => mark("failed", message),
          onSuccess: () => mark("joined"),
        }),
      )
    })

    yield* Effect.forEach(reserved, admit, { concurrency: 4, discard: true })

    return yield* store.find(swarm.id)
  })

  const review = Effect.fnUntraced(function* (id: string, threadId: string, approve: boolean) {
    const updated = yield* store.update(id, (swarm) =>
      Effect.gen(function* () {
        const member = memberOf(swarm, threadId)

        if (member?.state !== "proposed")
          return yield* new ThreadError({ message: "That invitation has already been decided." })

        if (approve && swarm.recruitment === "fixed") return yield* fixed()

        if (!swarm.on && approve)
          return yield* new ThreadError({
            message: "Turn the Swarm on before approving a recruit.",
          })

        return withMember(swarm, threadId, {
          state: approve ? "invited" : "declined",
          automatic: false,
        })
      }),
    )

    return approve ? yield* launch(updated, threadId) : updated
  })

  const add = Effect.fnUntraced(function* (
    swarm: Swarm,
    input: SwarmPeer & { purpose: string; requestId: string },
    invitedBy: string | null,
  ) {
    if (!swarm.on) return yield* new ThreadError({ message: "Turn the Swarm on first." })

    if (swarm.recruitment === "fixed") return yield* fixed()
    const existing = swarm.members.find((m) => m.requestId === input.requestId)

    if (existing) {
      if (
        existing.invitedBy !== invitedBy ||
        existing.purpose !== input.purpose ||
        existing.model !== input.model ||
        existing.effort !== input.effort ||
        existing.harness !== input.harness
      )
        return yield* new ThreadError({
          message: "This addition already belongs to a different request.",
        })

      return existing.state === "failed" || existing.state === "invited"
        ? yield* launch(swarm, existing.threadId)
        : swarm
    }

    const models = yield* threads.models(input.harness, localPlace)
    yield* offeredModel(models, input)
    const model = resolved(models, input)

    const peer = newMember(input, swarm.members.length + 1, yield* DateTime.now)

    const updated = yield* store.update(swarm.id, (current) => {
      if (invitedBy !== null && memberOf(current, invitedBy)?.state !== "joined")
        return Effect.fail(new ThreadError({ message: "Only a joined peer can recruit." }))

      const automatic =
        invitedBy !== null &&
        withinLimit(current) &&
        model !== undefined &&
        current.members.some(
          (m) =>
            m.purpose === null &&
            m.resolvedModel === model &&
            m.harness === input.harness &&
            m.effort === input.effort,
        )

      const member: SwarmMember = {
        ...peer,
        requestId: input.requestId,
        invitedBy,
        purpose: input.purpose,
        automatic,
        state: invitedBy === null || automatic ? "invited" : "proposed",
      }

      const reserved = automatic ? { ...member, resolvedModel: model } : member

      return Effect.succeed({ ...current, members: [...current.members, reserved] })
    })

    return memberOf(updated, peer.threadId)?.state === "invited"
      ? yield* launch(updated, peer.threadId)
      : updated
  })

  const remove = Effect.fnUntraced(function* (id: string, discardUncommitted: boolean) {
    const swarm = yield* store.find(id)

    if (swarm.on) yield* new ThreadError({ message: "Turn off the Swarm before removing it." })
    const place = yield* locate(swarm)

    if (place && !discardUncommitted) {
      const dirty = yield* git
        .run(place.folder, ["status", "--porcelain"])
        .pipe(gitFailure("Couldn't check for uncommitted work."))

      if (dirty)
        yield* new ThreadError({
          message:
            "The Swarm has uncommitted changes. Keep the worktree or explicitly discard those changes.",
        })
    }

    for (const member of swarm.members)
      yield* threads
        .remove(member.threadId)
        .pipe(Effect.catchTag("ThreadNotFound", () => Effect.void))

    if (place)
      yield* removeWorktree(git, place.path, place.folder, discardUncommitted).pipe(
        gitFailure("Couldn't remove the Swarm's worktree. Check the folder and retry."),
      )
    yield* store.forget(id)
  })

  return {
    add: (input: AddSwarmMember) =>
      swarmWork.exclusive(
        input.id,
        store.find(input.id).pipe(Effect.flatMap((swarm) => add(swarm, input, null))),
      ),
    recruit: Effect.fnUntraced(function* (
      swarm: Swarm,
      caller: { threadId: string; turnId: string },
      proposal: SwarmPeer & { purpose: string },
    ) {
      const requestId = createHash("sha256")
        .update(
          JSON.stringify([
            caller.threadId,
            caller.turnId,
            proposal.harness,
            proposal.model,
            proposal.effort,
            proposal.purpose,
          ]),
        )
        .digest("hex")

      const updated = yield* add(swarm, { ...proposal, requestId }, caller.threadId)
      const member = updated.members.find((m) => m.requestId === requestId)

      if (!member)
        return yield* new ThreadError({ message: "The recruit is missing from the roster." })

      return member
    }),
    dismiss: (id: string, threadId: string) =>
      swarmWork.exclusive(
        id,
        Effect.gen(function* () {
          const swarm = yield* store.find(id)

          if (!swarm.on || memberOf(swarm, threadId)?.state !== "joined")
            return yield* new ThreadError({ message: "Choose a joined member of an active Swarm." })
          yield* delivery.cancel(id, threadId)

          return yield* store.update(id, (current) =>
            Effect.succeed(withMember(current, threadId, { state: "left", doing: null })),
          )
        }),
      ),
    review: (id: string, threadId: string, approve: boolean) =>
      swarmWork.exclusive(id, review(id, threadId, approve)),
    start: (input: NewSwarm) =>
      swarmWork.exclusive(
        input.id,
        store.reserve(input).pipe(Effect.flatMap((swarm) => launch(swarm))),
      ),
    retry: (id: string) =>
      swarmWork.exclusive(id, store.find(id).pipe(Effect.flatMap((swarm) => launch(swarm)))),
    setOn: (id: string, on: boolean) =>
      swarmWork.exclusive(
        id,
        Effect.gen(function* () {
          if (!on) yield* delivery.cancel(id)

          return yield* store.update(id, (swarm) => Effect.succeed({ ...swarm, on }))
        }),
      ),
    remove: (id: string, discardUncommitted: boolean) =>
      swarmWork.exclusive(id, remove(id, discardUncommitted)),
  }
})

export class SwarmLaunch extends Context.Service<SwarmLaunch, Effect.Success<typeof make>>()(
  "@glass/server/SwarmLaunch",
) {
  static readonly layer = Layer.effect(SwarmLaunch, make)
}
