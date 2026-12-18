import { type NewSwarm, type Swarm, type SwarmMember, ThreadError } from "@glass/contracts"
import { Context, Effect, FileSystem, Layer } from "effect"
import { relative } from "node:path"
import { gitFailure, listWorktrees, removeWorktree } from "./checkoutGit"
import { warn } from "./diagnosticLog"
import { Git } from "./git"
import { LocalCheckouts } from "./LocalCheckouts"
import { LocalPlacement, worktreeFolder } from "./LocalPlacement"
import { ServerConfig } from "./ServerConfig"
import { SwarmDelivery } from "./SwarmDelivery"
import { SwarmStore, memberOf, swarmBranch, swarmWork, withMember } from "./SwarmStore"
import { Threads } from "./Threads"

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

    const worktree = yield* prepare(swarm).pipe(
      Effect.tapError(({ message }) =>
        only === undefined
          ? Effect.void
          : store.update(swarm.id, (current) =>
              Effect.succeed(withMember(current, only, { state: "failed", problem: message })),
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

      if (peer.state === "failed") yield* mark("invited")

      yield* threads.admitPeer(swarm, peer, worktree).pipe(
        Effect.matchEffect({
          onFailure: ({ message }) => mark("failed", message),
          onSuccess: () => (peer.invitedBy === null ? mark("joined") : Effect.void),
        }),
      )
    })

    yield* Effect.forEach(pending, admit, { concurrency: 4, discard: true })

    return yield* store.find(swarm.id)
  })

  const review = Effect.fnUntraced(function* (id: string, threadId: string, approve: boolean) {
    const updated = yield* store.update(id, (swarm) =>
      Effect.gen(function* () {
        const member = memberOf(swarm, threadId)

        if (member?.state !== "proposed")
          return yield* new ThreadError({ message: "That invitation has already been decided." })

        if (!swarm.on && approve)
          return yield* new ThreadError({
            message: "Turn the Swarm on before approving a recruit.",
          })

        return withMember(swarm, threadId, { state: approve ? "invited" : "declined" })
      }),
    )

    return approve ? yield* launch(updated, threadId) : updated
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
