import { createHash } from "node:crypto"

export const blobSha = (contents: string | Buffer) =>
  createHash("sha1")
    .update("blob " + Buffer.byteLength(contents) + "\0")
    .update(contents)
    .digest("hex")

interface Branches {
  readonly defaultBranch: string | null
  readonly branches: ReadonlyArray<string>
}

const keyOf = (owner: string, repo: string) => [owner, repo].join("/").toLowerCase()

export const fakeRepositories = () => {
  const repositories = new Map<string, Branches>()

  return {
    seedBranches: ({ owner, repo }: { owner: string; repo: string }, seed: Branches) => {
      repositories.set(keyOf(owner, repo), seed)
    },
    branches: (owner: string, repo: string) => repositories.get(keyOf(owner, repo))?.branches,
    defaultBranch: (owner: string, repo: string) =>
      repositories.get(keyOf(owner, repo))?.defaultBranch,
  }
}
