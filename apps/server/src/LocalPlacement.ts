import {
  folderName,
  InvalidLocalCheckout,
  isLocalFolder,
  isOnGitHub,
  type LocalFolder,
  ThreadError,
  type ThreadCheckout,
  type ThreadRepository,
  type GitRepository,
  type ThreadStart,
} from "@glass/contracts"
import { Context, Effect, FileSystem, Layer, Option } from "effect"
import { removeFolder } from "./removeFolder"
import { folderRemover, requireDrive } from "./removedFolders"
import { join } from "node:path"
import {
  addWorktree,
  baseRefOf,
  discardWorktree,
  gitFailure,
  keepDetachedCommit,
  unregisterWorktree,
} from "./checkoutGit"
import { filesIn } from "./fileSearch"
import { Git } from "./git"
import { type CarriedOn, LocalAgentHost } from "./LocalAgentHost"
import { LocalCheckouts, workTreeOf } from "./LocalCheckouts"
import { asThreadError, type Placement, type PlacedThread, type SubscribeLost } from "./Placement"
import { ServerConfig } from "./ServerConfig"
import { SettingsStore } from "./SettingsStore"
import { warn } from "./diagnosticLog"
import { storedOr } from "./storedOr"
import { usableWorktreesFolder } from "./worktreesFolder"

const worktreesOf = (repository: GitRepository) =>
  isOnGitHub(repository)
    ? [repository.owner, repository.repo]
    : ["_local", folderName(repository).replace(":", "")]

const stored = storedOr(
  () => new ThreadError({ message: "Couldn't make the Thread's folder. Try again." }),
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
      const settings = yield* SettingsStore
      const removeInBackground = yield* folderRemover

      const newWorktreesFolder = Effect.gen(function* () {
        const { worktreesFolder } = yield* settings.read()

        if (worktreesFolder === null) return join(config.dataDirectory, "worktrees")

        yield* usableWorktreesFolder(worktreesFolder)

        return worktreesFolder
      }).pipe(
        Effect.catchTags({
          SettingsError: ({ message }) => Effect.fail(new ThreadError({ message })),
          InvalidWorktreesFolder: ({ message }) =>
            Effect.fail(
              new ThreadError({
                message: `${message} You can change the worktrees folder in Settings.`,
              }),
            ),
        }),
      )

      const placeFolder = Effect.fnUntraced(function* (threadId: string) {
        const folder = join(config.dataDirectory, "threads", threadId)

        yield* fs.makeDirectory(folder, { recursive: true }).pipe(stored("make a Thread's folder"))

        return {
          folder,
          discard: Effect.tryPromise(() => removeFolder(folder, 10)).pipe(Effect.ignore),
        }
      })

      const placeInUsersFolder = Effect.fnUntraced(function* (chosen: LocalFolder) {
        const { path } = yield* checkouts.get(chosen)

        if (Option.isSome(yield* workTreeOf(git, path)))
          return yield* new InvalidLocalCheckout({
            message: `${path} is in a git repository now. Choose the folder again.`,
          })

        return { folder: path, discard: Effect.void }
      })

      const place = Effect.fn("LocalPlacement.place")(function* (
        threadId: string,
        from: ThreadStart | null,
        branch: string,
      ) {
        if (from === null) return yield* placeFolder(threadId)

        if (isLocalFolder(from)) return yield* placeInUsersFolder(from)

        const { repository, baseBranch } = from
        const checkout = yield* checkouts.get(repository)

        const folder = join(yield* newWorktreesFolder, ...worktreesOf(repository), branch)

        yield* addWorktree(git, checkout, baseBranch, branch, folder)

        const discard = discardWorktree(git, checkout.path, folder, branch).pipe(Effect.ignore)

        return { folder, discard }
      })

      const checkoutOf = (repository: ThreadRepository) =>
        checkouts
          .get(repository)
          .pipe(
            Effect.catchTag("InvalidLocalCheckout", ({ message }) =>
              Effect.fail(new ThreadError({ message })),
            ),
          )

      const takenBranches = Effect.fn("LocalPlacement.takenBranches")(function* (
        repository: ThreadRepository,
        prefix: string,
      ) {
        const checkout = yield* checkoutOf(repository)
        const pattern = `refs/heads/${prefix}*`

        const [local, remote] = yield* Effect.all(
          [
            git.run(checkout.path, ["for-each-ref", "--format=%(refname)", pattern]),
            checkout.remote === null
              ? Effect.succeed("")
              : git.run(checkout.path, ["ls-remote", "--heads", checkout.remote, pattern]),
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

        return baseRefOf(remote, baseBranch)
      })

      const remove = Effect.fn("LocalPlacement.remove")(function* (placed: PlacedThread) {
        yield* host.unhost(placed.thread.id)

        const { name, branch, checkout: worktreeOf, usersFolder, sideChat, lead } = placed.thread
        const staysOnDisk = usersFolder !== null || (worktreeOf === null && lead === null)

        if (staysOnDisk || sideChat !== null) return

        const message = `Couldn't remove ${name}'s folder. Try again.`

        const checkout =
          placed.forReview || worktreeOf === null
            ? Option.none()
            : yield* checkouts.get(worktreeOf.repository).pipe(
                Effect.asSome,
                Effect.catchTag("InvalidLocalCheckout", () => Effect.succeedNone),
              )

        yield* requireDrive(fs, placed.folder).pipe(
          Effect.andThen(
            Option.isSome(checkout)
              ? keepDetachedCommit(git, checkout.value.path, placed.folder, branch)
              : Effect.void,
          ),
          Effect.andThen(removeInBackground(placed.folder)),
          Effect.tapError((cause) => warn("Couldn't remove the Thread's folder", cause)),
          Effect.catchTags(
            {
              DriveUnreachable: ({ root }) =>
                new ThreadError({
                  message: `Glass can't reach ${root}, where ${name}'s folder is. Connect its drive, then try again.`,
                }),
              GitFailed: () =>
                new ThreadError({
                  message: `Couldn't check ${name}'s folder for commits that are on no branch, or save them, so Glass kept the folder. Try again.`,
                }),
              FolderInUse: () =>
                new ThreadError({
                  message: `A program is still using ${name}'s folder, ${placed.folder}. Close that program, then try again.`,
                }),
            },
            () => new ThreadError({ message }),
          ),
        )

        if (Option.isSome(checkout))
          yield* unregisterWorktree(git, checkout.value.path, placed.folder).pipe(
            gitFailure(message),
          )
      })

      return LocalPlacement.of({
        harnesses: host.harnesses,
        refreshHarness: host.refreshHarness,
        commands: Effect.fnUntraced(function* (harness, repository, skills) {
          const folder =
            repository === null ? config.dataDirectory : (yield* checkouts.get(repository)).path

          return yield* host.client.pipe(
            Effect.flatMap((client) =>
              client.ListCommands({ harness, folder, skills, threadId: null }),
            ),
            Effect.mapError(asThreadError),
          )
        }),
        defaultBranch: (repository) =>
          checkouts.branches(repository).pipe(Effect.map(({ defaultBranch }) => defaultBranch)),
        branches: (repository) =>
          checkouts.branches(repository).pipe(Effect.map(({ branches }) => branches)),
        files: Effect.fnUntraced(function* (from) {
          if (isLocalFolder(from)) return yield* filesIn((yield* checkouts.get(from)).path)

          const { repository, baseBranch } = from
          const { path, remote } = yield* checkouts.get(repository)

          const listed = yield* git
            .runUntrimmed(path, [
              "ls-tree",
              "-r",
              "-z",
              "--name-only",
              baseRefOf(remote, baseBranch),
            ])
            .pipe(gitFailure(`Couldn't list the files on ${baseBranch}. Try again.`))

          return listed.split("\0").filter((file) => file !== "")
        }),
        place,
        takenBranches,
        prepareHost: ({ thread }) => host.clientFor(thread.id),
        connectedHost: () => host.running,
        hostIfPrepared: ({ folder }) =>
          requireDrive(fs, folder).pipe(
            Effect.andThen(fs.exists(folder)),
            Effect.tapError((cause) => warn("Couldn't check the Thread's worktree", cause)),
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
        resume: host.resumeThreads,
      })
    }),
  )
}
