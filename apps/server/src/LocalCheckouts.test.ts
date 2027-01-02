import * as NodeServices from "@effect/platform-node/NodeServices"
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { FollowedRepository } from "@glass/contracts"
import { Deferred, Effect, Fiber, FileSystem, Layer } from "effect"
import { addWorktree, unregisterWorktree } from "./checkoutGit"
import { Git } from "./git"
import { gitIn, seedClone } from "../test/gitRepositories"
import { overlappingGit } from "../test/overlappingGit"
import { LocalCheckouts } from "./LocalCheckouts"
import { migrationLoader } from "./Migrations"

const repository = new FollowedRepository({ owner: "glass-demo", repo: "checkout" })

it.effect("lists the remote branches while it finds the remote's default branch", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "glass-checkouts-" })
    const { checkout } = seedClone(directory, repository.owner, repository.repo)
    gitIn(checkout, "remote", "set-head", "origin", "develop")

    const checkouts = yield* LocalCheckouts
    yield* checkouts.link(checkout)

    const { defaultBranch, branches } = yield* checkouts.branches(repository)

    assert.equal(defaultBranch, "develop")
    assert.sameMembers([...branches], ["main", "develop"])
  }).pipe(
    Effect.provide(
      LocalCheckouts.layer.pipe(
        Layer.provide(overlappingGit(["for-each-ref", "symbolic-ref"])),
        Layer.provide(
          SqliteMigrator.layer({ loader: migrationLoader }).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
          ),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
)

it.effect(
  "locks a checkout from fetch through worktree creation while other clones remain free",
  () =>
    Effect.gen(function* () {
      const fetched = yield* Deferred.make<void>()
      const resume = yield* Deferred.make<void>()
      const log: Array<string> = []

      const git = Git.of({
        run: (path, args) =>
          Effect.gen(function* () {
            const command = args[0] === "-c" ? args.slice(2) : args
            log.push([path, ...command.slice(0, command[0] === "fetch" ? 1 : 2)].join(" "))

            if (args[0] === "fetch") {
              yield* Deferred.succeed(fetched, undefined)
              yield* Deferred.await(resume)
            }

            return ""
          }),
        runUntrimmed: () => Effect.die("unused"),
        isolated: () => Effect.die("unused"),
        isolatedUntrimmed: () => Effect.die("unused"),
      })

      const add = yield* Effect.forkChild(
        addWorktree(git, { path: "one", remote: "origin" }, "main", "work", "folder"),
      )

      yield* Deferred.await(fetched)

      const unregister = yield* Effect.forkChild(unregisterWorktree(git, "one", "gone"), {
        startImmediately: true,
      })

      yield* unregisterWorktree(git, "two", "gone")
      yield* Deferred.succeed(resume, undefined)
      yield* Fiber.join(add)
      yield* Fiber.join(unregister)

      assert.deepStrictEqual(log, [
        "one fetch",
        "two worktree remove",
        "one worktree add",
        "one worktree remove",
      ])
    }),
)
