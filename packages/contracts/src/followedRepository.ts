import { Option, Schema } from "effect"

export class FollowedRepository extends Schema.Class<FollowedRepository>("FollowedRepository")({
  owner: Schema.String.check(Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/)),
  repo: Schema.String.check(Schema.isPattern(/^(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/)),
}) {}

export const repositoryKey = ({ owner, repo }: Pick<FollowedRepository, "owner" | "repo">) =>
  `${owner.toLowerCase()}/${repo.toLowerCase()}`

export class InvalidRepositoryInput extends Schema.TaggedError<InvalidRepositoryInput>()(
  "InvalidRepositoryInput",
  { input: Schema.String },
) {}

const decodeRepository = Schema.decodeUnknownOption(FollowedRepository)

const parseGitHubRemote = (url: string) => {
  const [, owner, repo] =
    /^(?:(?:https?|git|ssh):\/\/)?(?:[^/@\s]+@)?github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    ) ?? []

  return owner === undefined || repo === undefined
    ? Option.none()
    : decodeRepository({ owner: owner.toLowerCase(), repo: repo.toLowerCase() })
}

export const githubRemoteOf = (remotes: string) => {
  const onGitHub = remotes.split(/\r?\n/).flatMap((line) => {
    const [, remote, url = ""] = /^remote\.(.+)\.url\s+(.+)$/.exec(line) ?? []
    const repository = parseGitHubRemote(url)

    return remote === undefined || Option.isNone(repository)
      ? []
      : [{ remote, repository: repository.value }]
  })

  return onGitHub.find(({ remote }) => remote === "origin") ?? onGitHub[0]
}
