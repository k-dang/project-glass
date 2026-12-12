import { NoCredentials, type TokenSource } from "@glass/contracts"
import { Config, Context, Effect, Exit, Layer, Option, Redacted } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { launchCommand } from "../processes"

interface ResolvedToken {
  readonly token: Redacted.Redacted
  readonly source: TokenSource
}

const fromEnv = (name: "GH_TOKEN" | "GITHUB_TOKEN") =>
  Config.option(Config.NonEmptyString(name)).pipe(
    Effect.map(
      Option.map((token): ResolvedToken => ({ token: Redacted.make(token), source: name })),
    ),
    Effect.orElseSucceed(() => Option.none<ResolvedToken>()),
  )

export class GitHubAuth extends Context.Service<
  GitHubAuth,
  {
    readonly resolveToken: Effect.Effect<ResolvedToken, NoCredentials>
    readonly forgetToken: Effect.Effect<void>
  }
>()("@glass/server/github/GitHubAuth") {
  static readonly layer = Layer.effect(
    GitHubAuth,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

      const fromGhCli = Effect.suspend(() =>
        spawner.string(launchCommand("gh", ["auth", "token"])),
      ).pipe(
        Effect.map((output) => output.trim()),
        Effect.map((token) =>
          token.length > 0
            ? Option.some<ResolvedToken>({ token: Redacted.make(token), source: "gh" })
            : Option.none<ResolvedToken>(),
        ),
        Effect.orElseSucceed(() => Option.none<ResolvedToken>()),
      )

      const lookUp = Effect.gen(function* () {
        for (const candidate of [fromEnv("GH_TOKEN"), fromEnv("GITHUB_TOKEN"), fromGhCli]) {
          const resolved = yield* candidate

          if (Option.isSome(resolved)) return resolved.value
        }

        return yield* new NoCredentials()
      }).pipe(Effect.withSpan("GitHubAuth.resolveToken"))

      const [resolveToken, forgetToken] = yield* Effect.cachedInvalidateWithTTL(lookUp, (exit) =>
        Exit.isSuccess(exit) ? "1 minute" : 0,
      )

      return GitHubAuth.of({ resolveToken, forgetToken })
    }),
  )
}
