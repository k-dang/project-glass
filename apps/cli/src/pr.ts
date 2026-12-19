import {
  parsePullRequestReference,
  referenceText,
  PullRequestRef,
  type FollowedRepository,
} from "@glass/contracts"
import { Effect, Option, Predicate, Schema } from "effect"
import { Argument, Command } from "effect/cli"
import { CliProblem, connect } from "./client"
import { print } from "./output"
import { repo, repository } from "./repository"

const options = {
  repo,
  ref: Argument.String("pr").pipe(
    Argument.filterMap(
      (value): Option.Option<number | PullRequestRef> =>
        /^\d+$/.test(value)
          ? Schema.decodeUnknownOption(PullRequestRef.fields.number)(Number(value))
          : Option.fromNullishOr(parsePullRequestReference(value)),
      () => "Pass a PR number, owner/repo#number or GitHub URL.",
    ),
    Argument.withDescription("PR number, owner/repo#number or GitHub URL."),
  ),
}

const reference = Effect.fnUntraced(function* (
  input: number | PullRequestRef,
  selected: Option.Option<FollowedRepository>,
) {
  if (Predicate.isNumber(input)) {
    const { owner, repo: name } = yield* repository(selected)

    return new PullRequestRef({ owner, repo: name, number: input })
  }

  if (Option.isSome(selected))
    return yield* new CliProblem({ message: "Use --repo with a PR number only." })

  return input
})

const show = Command.make(
  "show",
  options,
  Effect.fnUntraced(function* (flags) {
    const pullRequest = yield* reference(flags.ref, flags.repo)
    const client = yield* connect
    const workspace = yield* client.LoadPullRequest({ pullRequest })
    yield* print(workspace, ({ pullRequest: pr, files }) =>
      [
        `${referenceText(pr.ref)}  ${pr.title}`,
        `${pr.state} by ${pr.author}  ${pr.headBranch} → ${pr.baseBranch}`,
        pr.url,
        ...files.map((file) => file.path),
      ].join("\n"),
    )
  }),
).pipe(Command.withDescription("Show a pull request and its changed files."))

const review = Command.make(
  "review",
  options,
  Effect.fnUntraced(function* (flags) {
    const pullRequest = yield* reference(flags.ref, flags.repo)
    const client = yield* connect
    const { revision } = yield* client.LoadPullRequest({ pullRequest })
    yield* client.StartAgentReview({ pullRequest, revision })
    yield* print(
      { pullRequest, revision },
      () => `Requested an Agent review of ${referenceText(pullRequest)}.`,
    )
  }),
).pipe(Command.withDescription("Start a private Agent review of the current revision."))

export const prCommand = Command.make("pr").pipe(
  Command.withDescription("Read or review a pull request."),
  Command.withSubcommands([show, review]),
)
