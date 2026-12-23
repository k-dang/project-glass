import { ThreadError, type FollowedRepository, type ThreadCheckout } from "@glass/contracts"
import { Context, Effect, FileSystem, Layer, Option } from "effect"
import { removeFolder } from "./removeFolder"
import { folderRemover } from "./removedFolders"
import { join } from "node:path"
import { addWorktree, discardWorktree, gitFailure, pruneWorktrees } from "./checkoutGit"
import { Git } from "./git"
import { type CarriedOn, LocalAgentHost } from "./LocalAgentHost"
import { LocalCheckouts } from "./LocalCheckouts"
import { asThreadError, type Placement, type PlacedThread, type SubscribeLost } from "./Placement"
import { ServerConfig } from "./ServerConfig"
import { warn } from "./diagnosticLog"
import { storedOr } from "./storedOr"

const stored = storedOr(
  () => new ThreadError({ message: "Couldn't make the Lead's folder. Try again." }),
)

export class LocalPlacement extends Context.Service<
  LocalPlacement,
  Placement & {
    readonly subscribeLost: SubscribeLost
    readonly resume: Effect.Effect<CarriedOn>
  }
>()("@glass/server/LocalPlacement") {
  static readonly layer = Layer.effect(
    LocalPlacement,
    Effect.gen(function* () {
      const config = yield* ServerConfig
      const fs = yield* FileSystem.FileSystem
      const git = yield* Git
      const checkouts = yield* LocalCheckouts
      const host = yield* LocalAgentHost
      const removeInBackground = yield* folderRemover(join(config.dataDirectory, "removed"))

      const placeFolder = Effect.fnUntraced(function* (threadId: string) {
        const folder = join(config.dataDirectory, "leads", threadId)

        yield* fs.makeDirectory(folder, { recursive: true }).pipe(stored("make a Lead's folder"))

        return {
          folder,
          discard: Effect.tryPromise(() => removeFolder(folder, 10)).pipe(Effect.ignore),
        }
      })

      const place = Effect.fn("LocalPlacement.place")(function* (
        threadId: string,
        from: ThreadCheckout | null,
        branch: string,
      ) {
        if (from === null) return yield* placeFolder(threadId)

        const { repository, baseBranch } = from
        const checkout = yield* checkouts.get(repository)

        const folder = join(
          config.dataDirectory,
          "worktrees",
          repository.owner,
          repository.repo,
          branch,
        )

        yield* addWorktree(git, checkout, baseBranch, branch, folder)

        const discard = discardWorktree(git, checkout.path, folder, branch).pipe(Effect.ignore)

        return { folder, discard }
      })

      const checkoutOf = (repository: FollowedRepository) =>
        checkouts
          .get(repository)
          .pipe(
            Effect.catchTag("InvalidLocalCheckout", ({ message }) =>
              Effect.fail(new ThreadError({ message })),
            ),
          )

      const takenBranches = Effect.fn("LocalPlacement.takenBranches")(function* (
        repository: FollowedRepository,
        prefix: string,
      ) {
        const checkout = yield* checkoutOf(repository)
        const pattern = `refs/heads/${prefix}*`

        const [local, remote] = yield* Effect.all(
          [
            git.run(checkout.path, ["for-each-ref", "--format=%(refname)", pattern]),
            git.run(checkout.path, ["ls-remote", "--heads", checkout.remote, pattern]),
          ],
          { concurrency: "unbounded" },
        ).pipe(gitFailure(`Couldn't check whether ${prefix} is taken.`))

        return `${local}\n${remote}`.split("\n").map((line) => line.replace(/^.*refs\/heads\//, ""))
      })

      const baseRef = Effect.fn("LocalPlacement.baseRef")(function* ({
        repository,
        baseBranch,
      }: ThreadCheckout) {
        const { remote } = yield* checkoutOf(repository)

        return `refs/remotes/${remote}/${baseBranch}`
      })

      const remove = Effect.fn("LocalPlacement.remove")(function* (placed: PlacedThread) {
        yield* host.unhost(placed.thread.id)
        const message = `Couldn't remove ${placed.thread.name}'s folder. Try again.`

        yield* removeInBackground(placed.folder, placed.thread.id).pipe(
          Effect.tapError((cause) => warn("Couldn't remove the Thread's folder", cause)),
          Effect.mapError(() => new ThreadError({ message })),
        )

        if (placed.thread.checkout === null) return

        const checkout = yield* checkouts.get(placed.thread.checkout.repository).pipe(Effect.option)

        if (Option.isSome(checkout))
          yield* pruneWorktrees(git, checkout.value.path).pipe(gitFailure(message))
      })

      return LocalPlacement.of({
        harnesses: host.harnesses,
        refreshHarness: host.refreshHarness,
        commands: Effect.fnUntraced(function* (harness, repository, skills) {
          const { path } = yield* checkouts.get(repository)

          return yield* host.client.pipe(
            Effect.flatMap((client) =>
              client.ListCommands({ harness, folder: path, skills, threadId: null }),
            ),
            Effect.mapError(asThreadError),
          )
        }),
        defaultBranch: (repository) =>
          checkouts.branches(repository).pipe(Effect.map(({ defaultBranch }) => defaultBranch)),
        branches: (repository) =>
          checkouts.branches(repository).pipe(Effect.map(({ branches }) => branches)),
        files: Effect.fnUntraced(function* (repository, baseBranch) {
          const { path, remote } = yield* checkouts.get(repository)

          const listed = yield* git
            .runUntrimmed(path, ["ls-tree", "-r", "-z", "--name-only", `${remote}/${baseBranch}`])
            .pipe(gitFailure(`Couldn't list the files on ${baseBranch}. Try again.`))

          return listed.split("\0").filter((file) => file !== "")
        }),
        place,
        takenBranches,
        prepareHost: ({ thread }) => host.clientFor(thread.id),
        connectedHost: () => host.running,
        hostIfPrepared: ({ folder }) =>
          fs.exists(folder).pipe(
            Effect.tapError(Effect.logWarning),
            Effect.mapError(
              () =>
                new ThreadError({ message: "Couldn't check the Thread's worktree. Try again." }),
            ),
            Effect.flatMap((exists) =>
              exists ? host.client.pipe(Effect.map(Option.some)) : Effect.succeedNone,
            ),
          ),
        baseRef,
        remove,
        subscribeLost: host.subscribeStopped,
        resume: host.resume.pipe(Effect.map(({ carriedOn }) => carriedOn)),
      })
    }),
  )
}
