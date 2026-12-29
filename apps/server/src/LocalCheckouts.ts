import {
  ThreadError,
  Branches,
  FollowedRepository,
  InvalidLocalCheckout,
  LocalCheckout,
  LocalFolder,
  LocalRepository,
  isLocalFolder,
  preferredRemoteOf,
  repositoryKey,
  type ThreadRepository,
  githubRemoteOf,
} from "@glass/contracts"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { checkedOutBranchOf, defaultBranchOf, Git, isOutsideGit, topLevelOf } from "./git"
import { resolve } from "node:path"
import { storedOr } from "./storedOr"
import { repositoryColumns } from "./threadRows"
import { warn } from "./diagnosticLog"
import { WriteLock } from "./writeLock"

const unreadable = new InvalidLocalCheckout({
  message: "Git couldn't read that folder. Check that it exists and that git trusts it.",
})

export const workTreeOf = (git: Git["Service"], folder: string) =>
  topLevelOf(git, folder).pipe(
    Effect.asSome,
    Effect.catchIf(isOutsideGit, () => Effect.succeedNone),
    Effect.tapError((cause) => warn("Couldn't read a folder with git", cause)),
    Effect.mapError(() => unreadable),
  )

const checkoutLock = WriteLock.keyed("LocalCheckouts.checkout")

const LinkedCheckout = Schema.Struct({
  path: Schema.String,
  remote: Schema.NullOr(Schema.String),
  setupCommand: LocalCheckout.fields.setupCommand,
})

const decodeLinked = Schema.decodeUnknownEffect(Schema.Array(LinkedCheckout))

const decodeCheckouts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      owner: Schema.NullOr(FollowedRepository.fields.owner),
      repo: Schema.NullOr(FollowedRepository.fields.repo),
      path: Schema.String,
      git: Schema.BooleanFromBit,
      setupCommand: LocalCheckout.fields.setupCommand,
    }),
  ),
)

const decodeSetupCommand = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ setupCommand: LocalCheckout.fields.setupCommand })]),
)

const stored = storedOr(
  () => new ThreadError({ message: "Couldn't read or save your Local checkouts. Try again." }),
)

export class LocalCheckouts extends Context.Service<
  LocalCheckouts,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<LocalCheckout>, ThreadError>
    readonly link: (
      path: string,
      expected?: FollowedRepository,
    ) => Effect.Effect<LocalCheckout, InvalidLocalCheckout | ThreadError>
    readonly setSetupCommand: (
      repository: ThreadRepository,
      command: string | null,
    ) => Effect.Effect<void, ThreadError>
    readonly get: (
      repository: ThreadRepository,
    ) => Effect.Effect<typeof LinkedCheckout.Type, InvalidLocalCheckout | ThreadError>
    readonly branches: (
      repository: ThreadRepository,
    ) => Effect.Effect<Branches, InvalidLocalCheckout | ThreadError>
  }
>()("@glass/server/LocalCheckouts") {
  static readonly layer = Layer.effect(
    LocalCheckouts,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const git = yield* Git

      const get = Effect.fn("LocalCheckouts.get")(function* (repository: ThreadRepository) {
        const [found] = yield* sql`
          SELECT path, remote, setup_command AS setupCommand FROM local_checkout
          WHERE repository_key = ${repositoryKey(repository)}
            AND git = ${isLocalFolder(repository) ? 0 : 1}
        `.pipe(Effect.flatMap(decodeLinked), stored("read a Local checkout"))

        if (found === undefined)
          return yield* new InvalidLocalCheckout({
            message: `Link a Local checkout of ${repositoryKey(repository)} first.`,
          })

        return found
      })

      const hasRefs = (path: string, prefix: string) =>
        git.run(path, ["for-each-ref", "--count=1", prefix]).pipe(
          Effect.map((ref) => ref !== ""),
          Effect.tapError((cause) => warn("Couldn't list a folder's branches", cause)),
          Effect.mapError(() => unreadable),
        )

      const identify = Effect.fnUntraced(function* (chosen: string) {
        const top = yield* workTreeOf(git, chosen)

        if (Option.isNone(top)) {
          const path = resolve(chosen)

          return { repository: new LocalFolder({ path }), path, remote: null }
        }

        const path = top.value

        const config = yield* git
          .run(path, ["config", "--get-regexp", "^remote\\..*\\.url$"])
          .pipe(Effect.orElseSucceed(() => ""))

        const onGitHub = githubRemoteOf(config)

        if (onGitHub !== undefined) return { ...onGitHub, path }

        const repository = new LocalRepository({ path })
        const remote = preferredRemoteOf(config)

        if (remote !== undefined && (yield* hasRefs(path, `refs/remotes/${remote}/`)))
          return { repository, path, remote }

        if (!(yield* hasRefs(path, "refs/heads/")))
          return yield* new InvalidLocalCheckout({
            message:
              "That repository has no commits yet. Make its first commit, then choose it again.",
          })

        return { repository, path, remote: null }
      })

      const link = Effect.fn("LocalCheckouts.link")(function* (
        chosen: string,
        expected?: FollowedRepository,
      ) {
        const { repository, path, remote } = yield* identify(chosen)

        if (expected !== undefined && repositoryKey(repository) !== repositoryKey(expected))
          return yield* new InvalidLocalCheckout({
            message: `It isn't a clone of ${expected.owner}/${expected.repo}. Choose a folder whose GitHub remote is that repository.`,
          })

        const { owner, repo } = repositoryColumns(repository)

        const [{ setupCommand }] = yield* checkoutLock
          .step(repositoryKey(repository), {
            check: Effect.void,
            save: () =>
              sql`
                INSERT INTO local_checkout ${sql.insert({
                  repository_key: repositoryKey(repository),
                  owner,
                  repo,
                  path,
                  remote,
                  git: isLocalFolder(repository) ? 0 : 1,
                })}
                ON CONFLICT (repository_key) DO UPDATE
                SET path = excluded.path, remote = excluded.remote, git = excluded.git
                RETURNING setup_command AS setupCommand
              `.pipe(Effect.flatMap(decodeSetupCommand)),
            apply: (_, saved) => Effect.succeed(saved),
          })
          .pipe(stored("save a Local checkout"))

        return new LocalCheckout({ repository, path, setupCommand })
      })

      const branches = Effect.fn("LocalCheckouts.branches")(function* (
        repository: ThreadRepository,
      ) {
        const { path, remote } = yield* get(repository)

        if (isLocalFolder(repository)) return new Branches({ defaultBranch: null, branches: [] })

        const listBranches = git
          .run(path, [
            "for-each-ref",
            ...(remote === null
              ? ["--format=%(refname:strip=2)", "refs/heads"]
              : ["--format=%(refname:strip=3)", `refs/remotes/${remote}`]),
          ])
          .pipe(
            Effect.tapError((cause) => warn("Couldn't list branches", cause)),
            Effect.mapError(
              () =>
                new ThreadError({
                  message: `Couldn't list the branches in ${path}. Try again.`,
                }),
            ),
          )

        const [listed, head] = yield* Effect.all(
          [
            listBranches,
            remote === null ? checkedOutBranchOf(git, path) : defaultBranchOf(git, path, remote),
          ],
          {
            concurrency: "unbounded",
          },
        )

        const names = listed.split("\n").filter((branch) => branch !== "" && branch !== "HEAD")

        const defaultBranch = Option.getOrElse(
          Option.filter(head, (branch) => names.includes(branch)),
          () => ["main", "master"].find((branch) => names.includes(branch)) ?? names[0] ?? null,
        )

        return new Branches({ defaultBranch, branches: names })
      })

      return LocalCheckouts.of({
        list: Effect.fn("LocalCheckouts.list")(function* () {
          const rows = yield* sql`
            SELECT owner, repo, path, git, setup_command AS setupCommand
            FROM local_checkout ORDER BY owner IS NULL, repository_key
          `.pipe(Effect.flatMap(decodeCheckouts), stored("read the Local checkouts"))

          return rows.map(
            ({ owner, repo, path, git: usesGit, setupCommand }) =>
              new LocalCheckout({
                repository:
                  owner !== null && repo !== null
                    ? new FollowedRepository({ owner, repo })
                    : usesGit
                      ? new LocalRepository({ path })
                      : new LocalFolder({ path }),
                path,
                setupCommand,
              }),
          )
        }),
        link,
        setSetupCommand: Effect.fn("LocalCheckouts.setSetupCommand")(
          function* (repository, command) {
            yield* checkoutLock
              .step(repositoryKey(repository), {
                check: Effect.void,
                save: () => sql`
                  UPDATE local_checkout SET setup_command = ${command}
                  WHERE repository_key = ${repositoryKey(repository)}
                `,
                apply: () => Effect.void,
              })
              .pipe(stored("save a setup command"))
          },
        ),
        get,
        branches,
      })
    }),
  )
}
