import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { resolve } from "node:path"
import { isolatedGitEnv } from "./gitEnv"
import { launchCommand } from "./processes"
import { warn } from "./diagnosticLog"

export class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  args: Schema.Array(Schema.String),
  code: Schema.NullOr(Schema.Int),
  stdout: Schema.String,
  stderr: Schema.String,
}) {
  override get message() {
    const command = `git ${this.args.join(" ")}`

    return this.code === null
      ? `${command} didn't run`
      : `${command} exited with code ${this.code}: ${this.stderr.trim()}`
  }
}

const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(Stream.decodeText(), Stream.mkString)

export class Git extends Context.Service<
  Git,
  {
    readonly run: (
      cwd: string,
      args: ReadonlyArray<string>,
      env?: Record<string, string>,
    ) => Effect.Effect<string, GitFailed>
    readonly runUntrimmed: (
      cwd: string,
      args: ReadonlyArray<string>,
      env?: Record<string, string>,
    ) => Effect.Effect<string, GitFailed>
    readonly isolated: (
      args: ReadonlyArray<string>,
      env: Record<string, string>,
    ) => Effect.Effect<string, GitFailed>
    readonly isolatedUntrimmed: (
      args: ReadonlyArray<string>,
      env: Record<string, string>,
    ) => Effect.Effect<string, GitFailed>
  }
>()("@glass/server/Git") {
  static readonly layer = Layer.effect(
    Git,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

      const git = Effect.fnUntraced(function* (
        args: ReadonlyArray<string>,
        options: ChildProcess.CommandOptions,
      ) {
        const { stdout, stderr, code } = yield* Effect.scoped(
          Effect.gen(function* () {
            const child = yield* spawner.spawn(
              launchCommand("git", args, {
                ...options,
                env: { ...options.env, LC_ALL: "C" },
                stdin: "ignore",
              }),
            )

            const [out, err, exit] = yield* Effect.all(
              [collect(child.stdout), collect(child.stderr), child.exitCode],
              { concurrency: "unbounded" },
            )

            return { stdout: out, stderr: err, code: Number(exit) }
          }),
        ).pipe(
          Effect.tapError((cause) => warn("Couldn't run git", cause)),
          Effect.mapError(
            () => new GitFailed({ args: [...args], code: null, stdout: "", stderr: "" }),
          ),
        )

        if (code !== 0) return yield* new GitFailed({ args: [...args], code, stdout, stderr })

        return stdout
      })

      const userGit = (cwd: string, args: ReadonlyArray<string>, env: Record<string, string>) =>
        git(["-c", "core.fsmonitor=false", ...args], {
          cwd,
          env: { ...env, GIT_TERMINAL_PROMPT: "0" },
          extendEnv: true,
        })

      const isolatedGit = (args: ReadonlyArray<string>, env: Record<string, string>) =>
        git(args, { env: { ...isolatedGitEnv(), ...env }, extendEnv: false })

      return Git.of({
        run: (cwd, args, env = {}) => userGit(cwd, args, env).pipe(Effect.map((out) => out.trim())),
        runUntrimmed: (cwd, args, env = {}) => userGit(cwd, args, env),
        isolated: (args, env) => isolatedGit(args, env).pipe(Effect.map((out) => out.trim())),
        isolatedUntrimmed: isolatedGit,
      })
    }),
  )
}

export const withoutFetching = { GIT_NO_LAZY_FETCH: "1" }

export const topLevelOf = (git: Git["Service"], path: string) =>
  git.run(path, ["rev-parse", "--show-toplevel"]).pipe(Effect.map((printed) => resolve(printed)))

export const isOutsideGit = ({ stderr }: GitFailed) => /not a git repository \(or any/.test(stderr)

export const renameBranch = (git: Git["Service"], folder: string, from: string, to: string) =>
  git.run(folder, ["switch", "--no-track", "-c", to]).pipe(
    Effect.andThen(
      git.run(folder, ["update-ref", "-d", `refs/heads/${from}`]).pipe(
        Effect.tapError((cause) => warn("Couldn't delete the placeholder branch", cause)),
        Effect.ignore,
      ),
    ),
  )

export const checkedOutBranchOf = (git: Git["Service"], path: string) =>
  git.run(path, ["symbolic-ref", "--short", "HEAD"]).pipe(Effect.option)

export const previousBranchOf = (git: Git["Service"], path: string) =>
  git
    .run(path, ["rev-parse", "--abbrev-ref", "@{-1}"])
    .pipe(Effect.option, Effect.map(Option.filter((branch) => branch !== "" && branch !== "HEAD")))

export const defaultBranchOf = (git: Git["Service"], path: string, remote: string) =>
  git.run(path, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`]).pipe(
    Effect.map((ref) => ref.slice(remote.length + 1)),
    Effect.option,
  )
