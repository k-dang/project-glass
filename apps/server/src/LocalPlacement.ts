import { ThreadError, type FollowedRepository } from "@glass/contracts"
import { Context, Effect, FileSystem, Layer, Option } from "effect"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { withLockedCheckout } from "./checkoutGit"
import { Git, type GitFailed } from "./git"
import { type CarriedOn, LocalAgentHost } from "./LocalAgentHost"
import { LocalCheckouts } from "./LocalCheckouts"
import { asThreadError, type Placement, type PlacedThread, type SubscribeLost } from "./Placement"
import { ServerConfig } from "./ServerConfig"

const gitFailure =
  (message: string) =>
  <A, R>(effect: Effect.Effect<A, GitFailed, R>) =>
    effect.pipe(
      Effect.tapError((cause) => Effect.logWarning(message, cause)),
      Effect.mapError(() => new ThreadError({ message })),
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

      const place = Effect.fn("LocalPlacement.place")(function* (
        repository: FollowedRepository,
        baseBranch: string,
        branch: string,
      ) {
        const checkout = yield* checkouts.get(repository)

        const folder = join(
          config.dataDirectory,
          "worktrees",
          repository.owner,
          repository.repo,
          branch,
        )

        yield* withLockedCheckout(git, checkout.path, (locked) =>
          locked
            .fetch(checkout.remote, baseBranch)
            .pipe(
              gitFailure(
                `Couldn't fetch ${baseBranch} from ${checkout.remote}. Check the branch and your connection, then try again.`,
              ),
              Effect.andThen(
                locked
                  .addWorktree(branch, folder, `${checkout.remote}/${baseBranch}`)
                  .pipe(gitFailure(`Couldn't make a worktree for ${branch}. Try again.`)),
              ),
            ),
        )

        const discard = withLockedCheckout(git, checkout.path, (locked) =>
          locked.removeWorktree(folder),
        ).pipe(
          Effect.andThen(git.run(checkout.path, ["update-ref", "-d", `refs/heads/${branch}`])),
          Effect.ignore,
        )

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

      const baseRef = Effect.fn("LocalPlacement.baseRef")(function* ({ thread }: PlacedThread) {
        const checkout = yield* checkoutOf(thread.repository)

        return `refs/remotes/${checkout.remote}/${thread.baseBranch}`
      })

      const remove = Effect.fn("LocalPlacement.remove")(function* (placed: PlacedThread) {
        yield* host.unhost(placed.thread.id)
        const message = `Couldn't remove ${placed.thread.name}'s worktree. Try again.`

        // WARNING: Windows keeps a folder busy for a moment after a process in it exits, so retry as git worktree remove does.
        yield* Effect.tryPromise(() =>
          rm(placed.folder, { recursive: true, force: true, maxRetries: 10 }),
        ).pipe(
          Effect.tapError((cause) => Effect.logWarning(message, cause)),
          Effect.mapError(() => new ThreadError({ message })),
        )

        const checkout = yield* checkouts.get(placed.thread.repository).pipe(Effect.option)

        if (Option.isSome(checkout))
          yield* withLockedCheckout(
            git,
            checkout.value.path,
            (locked) => locked.pruneWorktrees,
          ).pipe(gitFailure(message))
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
