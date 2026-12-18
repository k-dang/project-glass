import { FollowedRepository, githubRemoteOf } from "@glass/contracts"
import { Effect, Option, Schema } from "effect"
import { Flag } from "effect/cli"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { CliProblem } from "./client"

export const repo = Flag.String("repo").pipe(
  Flag.withAlias("R"),
  Flag.withDescription("GitHub owner/repo. Defaults to this checkout's remote."),
  Flag.filterMap(
    (value) => {
      const [owner, name, ...extra] = value.toLowerCase().split("/")

      return extra.length
        ? Option.none()
        : Schema.decodeUnknownOption(FollowedRepository)({ owner, repo: name })
    },
    () => "Expected owner/repo.",
  ),
  Flag.optional,
)

const git = promisify(execFile)

const missing = new CliProblem({
  message: "Couldn't determine the repository. Pass --repo owner/repo.",
})

export const repository = Effect.fnUntraced(function* (input: Option.Option<FollowedRepository>) {
  if (Option.isSome(input)) return input.value

  const { stdout } = yield* Effect.tryPromise({
    try: (signal) =>
      git("git", ["config", "--local", "--get-regexp", "^remote\\..*\\.url$"], {
        signal,
        windowsHide: true,
      }),
    catch: () => missing,
  })

  const found = githubRemoteOf(stdout)

  if (!found) return yield* missing

  return found.repository
})
