import {
  type CheckoutRunReason,
  type NoCredentials,
  type PullRequestRef,
  type Revision,
  StaleRevision,
} from "@glass/contracts"
import {
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  type PlatformError,
  Predicate,
  Redacted,
  type Scope,
} from "effect"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { Git } from "./git"
import { gitBasicAuthorization } from "./gitEnv"
import { WriteLock } from "./writeLock"
import { GitHubAuth } from "./github/GitHubAuth"
import { Deadlines, ServerConfig } from "./ServerConfig"
import { annotateUnit } from "./wideEvents"

export const repositoryLock = WriteLock.keyed("Checkouts.repository")

export class CheckoutFailure extends Data.TaggedError("CheckoutFailure")<{
  readonly reason: "unreachable" | "access-refused" | "fetch-failed" | "timeout" | "storage"
}> {}

const failureMessages: Record<CheckoutFailure["reason"], readonly [CheckoutRunReason, string]> = {
  "access-refused": [
    "no-access",
    "Your GitHub Connection can't read this repository's code. Check its access, then try again.",
  ],
  unreachable: [
    "fetch-failed",
    "Couldn't reach the repository to fetch the PR's code. Check your connection, then try again.",
  ],
  "fetch-failed": [
    "fetch-failed",
    "Fetching the PR's code failed. Git's output is in Glass's backend log; try again.",
  ],
  timeout: ["fetch-failed", "Fetching the PR's code took too long. Try again."],
  storage: [
    "storage",
    "Couldn't prepare a copy of the PR's code. Check that your disk has free space, then try again.",
  ],
}

export const checkoutProblem = (
  error: CheckoutFailure | StaleRevision | NoCredentials,
): readonly [CheckoutRunReason, string] => {
  if (Predicate.isTagged(error, "StaleRevision"))
    return [
      "stale-revision",
      "The PR has new commits since Glass loaded it. Reload, then try again.",
    ]

  if (Predicate.isTagged(error, "NoCredentials"))
    return ["no-access", "Glass isn't signed in to GitHub, so it can't fetch the PR's code."]

  return failureMessages[error.reason]
}

const failureReason = (output: string): CheckoutFailure["reason"] => {
  if (/could not read Username|Authentication failed|returned error: 40[13]/i.test(output))
    return "access-refused"

  if (/repository '.*' not found|Could not resolve host|Failed to connect/i.test(output))
    return "unreachable"

  return "fetch-failed"
}

const authenticatedEnv = (token: Redacted.Redacted) => ({
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "credential.helper",
  GIT_CONFIG_VALUE_0: "",
  GIT_CONFIG_KEY_1: "http.extraHeader",
  GIT_CONFIG_VALUE_1: `Authorization: ${gitBasicAuthorization(Redacted.value(token))}`,
})

const storageFailure = <A, E, R>(effect: Effect.Effect<A, E | PlatformError.PlatformError, R>) =>
  effect.pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.logWarning("Couldn't prepare the checkout", error).pipe(
        Effect.andThen(Effect.fail(new CheckoutFailure({ reason: "storage" }))),
      ),
    ),
  )

export class Checkouts extends Context.Service<
  Checkouts,
  {
    readonly checkout: (
      pr: PullRequestRef,
      revision: Revision,
    ) => Effect.Effect<string, CheckoutFailure | StaleRevision | NoCredentials, Scope.Scope>
    readonly checkoutInto: (
      pr: PullRequestRef,
      revision: Revision,
      folder: string,
    ) => Effect.Effect<void, CheckoutFailure | StaleRevision | NoCredentials>
  }
>()("@glass/server/Checkouts") {
  static readonly layer = Layer.effect(
    Checkouts,
    Effect.gen(function* () {
      const config = yield* ServerConfig
      const deadlines = yield* Deadlines
      const auth = yield* GitHubAuth
      const fs = yield* FileSystem.FileSystem
      const gitService = yield* Git

      const git = (args: ReadonlyArray<string>, env: Record<string, string>) =>
        gitService.isolated(args, env).pipe(
          Effect.tapError(({ stderr }) =>
            Effect.logWarning(`git ${args.join(" ")} failed`, stderr),
          ),
          Effect.mapError(
            ({ code, stderr }) =>
              new CheckoutFailure({
                reason: code === null ? "fetch-failed" : failureReason(stderr),
              }),
          ),
        )

      const removeStaleLockFiles = Effect.fnUntraced(function* (clone: string) {
        const top = yield* fs.readDirectory(clone)
        const refs = yield* fs.readDirectory(join(clone, "refs"), { recursive: true })
        const paths = [...top, ...refs.map((path) => join("refs", path))]

        for (const lockFile of paths.filter((path) => path.endsWith(".lock"))) {
          yield* fs.remove(join(clone, lockFile))
        }
      })

      const ensureClone = Effect.fnUntraced(function* (
        repository: string,
        clone: string,
        env: Record<string, string>,
      ) {
        const url = `${config.gitRemote}/${repository}.git`

        const existing = yield* fs.exists(clone)
        yield* annotateUnit({ clone: existing ? "existing" : "new" })

        if (existing) {
          yield* removeStaleLockFiles(clone)
          yield* git(["--git-dir", clone, "remote", "set-url", "origin", url], env)

          return
        }

        const partial = `${clone}.${randomUUID()}.partial`
        yield* fs.makeDirectory(dirname(clone), { recursive: true })

        yield* git(
          ["clone", "--bare", "--filter=blob:none", "--no-tags", "--quiet", url, partial],
          env,
        ).pipe(
          Effect.andThen(fs.rename(partial, clone)),
          Effect.ensuring(fs.remove(partial, { recursive: true, force: true }).pipe(Effect.ignore)),
        )
      })

      const checkoutFromSharedClone = Effect.fnUntraced(function* (
        pr: PullRequestRef,
        revision: Revision,
        files: string,
      ) {
        const repository = `${pr.owner.toLowerCase()}/${pr.repo.toLowerCase()}`
        const clone = join(config.dataDirectory, "repos", repository)
        const ref = `refs/pull/${pr.number}/head`
        const gitDirectory = join(files, ".git")

        yield* Effect.gen(function* () {
          const { token } = yield* auth.resolveToken
          const env = authenticatedEnv(token)

          yield* ensureClone(repository, clone, env)
          // WARNING: Fetch the base into a ref so git maintenance never prunes the base commit.
          yield* git(
            [
              "--git-dir",
              clone,
              "fetch",
              "--quiet",
              "--no-tags",
              "origin",
              `+${ref}:${ref}`,
              `+${revision.base}:refs/pull/${pr.number}/base`,
            ],
            env,
          )

          const head = yield* git(
            ["--git-dir", clone, "rev-parse", "--verify", `${ref}^{commit}`],
            env,
          )

          if (head !== revision.head) return yield* new StaleRevision()

          yield* fs.makeDirectory(files)
          yield* git(["init", "--quiet", "--template=", files], env)
          yield* fs.writeFileString(
            join(gitDirectory, "objects", "info", "alternates"),
            `${join(clone, "objects")}\n`,
          )

          // WARNING: Run in the clone, whose promisor remote fetches the blobs a blobless clone lacks.
          yield* git(
            ["--git-dir", clone, "--work-tree", files, "read-tree", "--reset", "-u", head],
            {
              ...env,
              GIT_INDEX_FILE: join(gitDirectory, "index"),
            },
          )

          const prefetchDiffBlobs = git(
            ["--git-dir", clone, "diff", "--numstat", `${revision.base}...${head}`],
            env,
          )

          yield* prefetchDiffBlobs

          return yield* git(
            ["--git-dir", gitDirectory, "update-ref", "--no-deref", "HEAD", head],
            env,
          ).pipe(Effect.asVoid)
        }).pipe(
          Effect.timeoutOrElse({
            duration: deadlines.checkoutMs,
            orElse: () => Effect.fail(new CheckoutFailure({ reason: "timeout" })),
          }),
          (effect) => repositoryLock.exclusive(repository, effect),
        )
      })

      const checkout = Effect.fn("Checkouts.checkout")(function* (
        pr: PullRequestRef,
        revision: Revision,
      ) {
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "glass-checkout-" })
        const files = join(directory, pr.repo)

        yield* checkoutFromSharedClone(pr, revision, files)

        return files
      }, storageFailure)

      const checkoutInto = Effect.fn("Checkouts.checkoutInto")(function* (
        pr: PullRequestRef,
        revision: Revision,
        folder: string,
      ) {
        yield* fs.makeDirectory(dirname(folder), { recursive: true })
        yield* checkoutFromSharedClone(pr, revision, folder).pipe(
          Effect.onError(() =>
            fs.remove(folder, { recursive: true, force: true }).pipe(Effect.ignore),
          ),
        )
      }, storageFailure)

      return Checkouts.of({ checkout, checkoutInto })
    }),
  )
}
