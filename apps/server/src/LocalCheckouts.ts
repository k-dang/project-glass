import {
  ThreadError,
  Branches,
  FollowedRepository,
  InvalidLocalCheckout,
  LocalCheckout,
  repositoryKey,
  githubRemoteOf,
} from "@glass/contracts"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { defaultBranchOf, Git, topLevelOf } from "./git"
import { storedOr } from "./storedOr"
import { warn } from "./diagnosticLog"
import { WriteLock } from "./writeLock"

const checkoutLock = WriteLock.keyed("LocalCheckouts.checkout")

const LinkedCheckout = Schema.Struct({
  path: Schema.String,
  remote: Schema.String,
  setupCommand: LocalCheckout.fields.setupCommand,
})

const decodeLinked = Schema.decodeUnknownEffect(Schema.Array(LinkedCheckout))

const decodeCheckouts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      owner: FollowedRepository.fields.owner,
      repo: FollowedRepository.fields.repo,
      path: Schema.String,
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
    ) => Effect.Effect<LocalCheckout, InvalidLocalCheckout | ThreadError>
    readonly setSetupCommand: (
      repository: FollowedRepository,
      command: string | null,
    ) => Effect.Effect<void, ThreadError>
    readonly get: (
      repository: FollowedRepository,
    ) => Effect.Effect<typeof LinkedCheckout.Type, InvalidLocalCheckout | ThreadError>
    readonly branches: (
      repository: FollowedRepository,
    ) => Effect.Effect<Branches, InvalidLocalCheckout | ThreadError>
  }
>()("@glass/server/LocalCheckouts") {
  static readonly layer = Layer.effect(
    LocalCheckouts,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const git = yield* Git

      const get = Effect.fn("LocalCheckouts.get")(function* (repository: FollowedRepository) {
        const [found] = yield* sql`
          SELECT path, remote, setup_command AS setupCommand FROM local_checkout
          WHERE owner = ${repository.owner} AND repo = ${repository.repo}
        `.pipe(Effect.flatMap(decodeLinked), stored("read a Local checkout"))

        if (found === undefined)
          return yield* new InvalidLocalCheckout({
            message: `Link a Local checkout of ${repositoryKey(repository)} first.`,
          })

        return found
      })

      const link = Effect.fn("LocalCheckouts.link")(function* (path: string) {
        const notAClone = new InvalidLocalCheckout({
          message:
            "That folder isn't a clone of a GitHub repository. Choose the folder you cloned it into.",
        })

        const top = yield* topLevelOf(git, path).pipe(Effect.mapError(() => notAClone))

        const remotes = yield* git
          .run(top, ["config", "--get-regexp", "^remote\\..*\\.url$"])
          .pipe(Effect.orElseSucceed(() => ""))

        const found = githubRemoteOf(remotes)

        if (found === undefined) return yield* notAClone

        const { remote, repository } = found
        const { owner, repo } = repository

        const [{ setupCommand }] = yield* checkoutLock
          .step(repositoryKey(repository), {
            check: Effect.void,
            save: () =>
              sql`
                INSERT INTO local_checkout ${sql.insert({ owner, repo, path: top, remote })}
                ON CONFLICT (owner, repo) DO UPDATE SET path = excluded.path, remote = excluded.remote
                RETURNING setup_command AS setupCommand
              `.pipe(Effect.flatMap(decodeSetupCommand)),
            apply: (_, saved) => Effect.succeed(saved),
          })
          .pipe(stored("save a Local checkout"))

        return new LocalCheckout({ repository, path: top, setupCommand })
      })

      const branches = Effect.fn("LocalCheckouts.branches")(function* (
        repository: FollowedRepository,
      ) {
        const { path, remote } = yield* get(repository)

        const listBranches = git
          .run(path, ["for-each-ref", "--format=%(refname:strip=3)", `refs/remotes/${remote}`])
          .pipe(
            Effect.tapError((cause) => warn("Couldn't list branches", cause)),
            Effect.mapError(
              () =>
                new ThreadError({
                  message: `Couldn't list the branches in ${path}. Try again.`,
                }),
            ),
          )

        const [listed, remoteHead] = yield* Effect.all(
          [listBranches, defaultBranchOf(git, path, remote)],
          {
            concurrency: "unbounded",
          },
        )

        const names = listed.split("\n").filter((branch) => branch !== "" && branch !== "HEAD")

        const defaultBranch = Option.getOrElse(
          Option.filter(remoteHead, (branch) => names.includes(branch)),
          () => ["main", "master"].find((branch) => names.includes(branch)) ?? names[0] ?? null,
        )

        return new Branches({ defaultBranch, branches: names })
      })

      return LocalCheckouts.of({
        list: Effect.fn("LocalCheckouts.list")(function* () {
          const rows = yield* sql`
            SELECT owner, repo, path, setup_command AS setupCommand
            FROM local_checkout ORDER BY owner, repo
          `.pipe(Effect.flatMap(decodeCheckouts), stored("read the Local checkouts"))

          return rows.map(
            ({ owner, repo, path, setupCommand }) =>
              new LocalCheckout({
                repository: new FollowedRepository({ owner, repo }),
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
                  WHERE owner = ${repository.owner} AND repo = ${repository.repo}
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
