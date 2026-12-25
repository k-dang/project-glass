import { Option, Schema } from "effect"

export class FollowedRepository extends Schema.Class<FollowedRepository>("FollowedRepository")({
  owner: Schema.String.check(Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/)),
  repo: Schema.String.check(Schema.isPattern(/^(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/)),
}) {}

export class LocalRepository extends Schema.TaggedClass<LocalRepository>()("LocalRepository", {
  path: Schema.String,
}) {}

export class LocalFolder extends Schema.TaggedClass<LocalFolder>()("LocalFolder", {
  path: Schema.String,
}) {}

export const GitRepository = Schema.Union([FollowedRepository, LocalRepository])

export type GitRepository = typeof GitRepository.Type

export const ThreadRepository = Schema.Union([...GitRepository.members, LocalFolder])

export type ThreadRepository = typeof ThreadRepository.Type

export const isLocalFolder = Schema.is(LocalFolder)

export const isOnGitHub = Schema.is(FollowedRepository)

export const repositoryKey = (
  repository: Pick<FollowedRepository, "owner" | "repo"> | LocalRepository | LocalFolder,
) =>
  "path" in repository
    ? repository.path
    : `${repository.owner.toLowerCase()}/${repository.repo.toLowerCase()}`

export const folderName = ({ path }: LocalRepository | LocalFolder) =>
  path.split(/[\\/]/).findLast((part) => part !== "") ?? path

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

const remotesIn = (config: string) =>
  config.split(/\r?\n/).flatMap((line) => {
    const [, remote, url = ""] = /^remote\.(.+)\.url\s+(.+)$/.exec(line) ?? []

    return remote === undefined ? [] : [{ remote, url }]
  })

const preferred = <A extends { readonly remote: string }>(remotes: ReadonlyArray<A>) =>
  remotes.find(({ remote }) => remote === "origin") ?? remotes[0]

export const preferredRemoteOf = (config: string) => preferred(remotesIn(config))?.remote

export const githubRemoteOf = (config: string) =>
  preferred(
    remotesIn(config).flatMap(({ remote, url }) => {
      const repository = parseGitHubRemote(url)

      return Option.isNone(repository) ? [] : [{ remote, repository: repository.value }]
    }),
  )
