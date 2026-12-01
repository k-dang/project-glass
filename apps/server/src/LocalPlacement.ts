import { AgentHarness, ThreadError, type FollowedRepository } from "@glass/contracts"
import { Context, Effect, FileSystem, Layer, Option, Stream } from "effect"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { isPlaceholderBranch, placeholderBranch } from "./BranchNames"
import { Git, type GitFailed, renameBranch } from "./git"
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
      const hosted = new Set<string>()

      const place = Effect.fn("LocalPlacement.place")(function* (
        repository: FollowedRepository,
        baseBranch: string,
      ) {
        const checkout = yield* checkouts.get(repository)
        const name = placeholderBranch()

        yield* git
          .run(checkout.path, ["fetch", checkout.remote, baseBranch])
          .pipe(
            gitFailure(
              `Couldn't fetch ${baseBranch} from ${checkout.remote}. Check the branch and your connection, then try again.`,
            ),
          )

        const folder = join(
          config.dataDirectory,
          "worktrees",
          repository.owner,
          repository.repo,
          name,
        )

        yield* git
          .run(checkout.path, [
            "worktree",
            "add",
            "--no-track",
            "-b",
            name,
            folder,
            `${checkout.remote}/${baseBranch}`,
          ])
          .pipe(gitFailure(`Couldn't make a worktree for ${name}. Try again.`))

        const discard = git
          .run(checkout.path, ["worktree", "remove", "--force", folder])
          .pipe(
            Effect.andThen(git.run(checkout.path, ["update-ref", "-d", `refs/heads/${name}`])),
            Effect.ignore,
          )

        return { branch: name, folder, discard }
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

      // WARNING: `git branch -m` and `branch -D` rewrite .git/config, which fails on Windows while any other git process reads it.
      const useBranch = ({ thread, folder }: PlacedThread, branch: string) =>
        git.run(folder, ["branch", "--show-current"]).pipe(
          Effect.flatMap((current) =>
            current === "" || isPlaceholderBranch(current)
              ? renameBranch(git, folder, thread.branch, branch).pipe(Effect.as(branch))
              : Effect.succeed(current),
          ),
          gitFailure(`Couldn't rename the Thread's branch to ${branch}.`),
          Effect.withSpan("LocalPlacement.useBranch"),
        )

      const baseRef = Effect.fn("LocalPlacement.baseRef")(function* ({ thread }: PlacedThread) {
        const checkout = yield* checkoutOf(thread.repository)

        return `refs/remotes/${checkout.remote}/${thread.baseBranch}`
      })

      const worktreeExists = ({ folder }: PlacedThread) =>
        fs.exists(folder).pipe(Effect.orElseSucceed(() => false))

      const remove = Effect.fn("LocalPlacement.remove")(function* (placed: PlacedThread) {
        hosted.delete(placed.thread.id)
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
          yield* git.run(checkout.value.path, ["worktree", "prune"]).pipe(gitFailure(message))
      })

      return LocalPlacement.of({
        harnesses: AgentHarness.literals,
        models: (harness) =>
          host.client.pipe(
            Effect.flatMap((client) => client.ListModels({ harness })),
            Effect.mapError(asThreadError),
          ),
        commands: Effect.fnUntraced(function* (harness, repository, skills) {
          const { path } = yield* checkouts.get(repository)

          return yield* host.client.pipe(
            Effect.flatMap((client) => client.ListCommands({ harness, folder: path, skills })),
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
        useBranch,
        prepareHost: ({ thread }) =>
          host.client.pipe(Effect.tap(() => Effect.sync(() => void hosted.add(thread.id)))),
        connectedHost: () => host.running,
        hostIfPrepared: (placed) =>
          worktreeExists(placed).pipe(
            Effect.flatMap((exists) =>
              exists ? host.client.pipe(Effect.map(Option.some)) : Effect.succeedNone,
            ),
          ),
        baseRef,
        remove,
        subscribeLost: host.subscribeStopped.pipe(Effect.map(Stream.map(() => [...hosted]))),
        resume: host.resume.pipe(
          Effect.map(({ carriedOn }) => {
            for (const threadId of carriedOn) hosted.add(threadId)

            return carriedOn
          }),
        ),
      })
    }),
  )
}
