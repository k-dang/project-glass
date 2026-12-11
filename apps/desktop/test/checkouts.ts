import { Effect } from "effect"
import { join } from "node:path"
import { gitIn, seedClone } from "../../server/test/gitRepositories"
import { GlassHome, type TestBackend } from "./testBackend"

interface Repository {
  readonly owner: string
  readonly repo: string
}

export const checkoutPath = ({ repo }: Repository) =>
  Effect.map(GlassHome, ({ directory }) => join(directory, "repositories", repo))

export const linkedCheckout = (
  repository: Repository,
  { only }: { readonly only?: string } = {},
): TestBackend => ({
  setup: (client) =>
    Effect.gen(function* () {
      const { directory } = yield* GlassHome

      const path = seedClone(
        join(directory, "repositories"),
        repository.owner,
        repository.repo,
      ).checkout

      if (only !== undefined) {
        gitIn(path, "update-ref", `refs/remotes/origin/${only}`, "refs/remotes/origin/main")
        gitIn(path, "symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${only}`)

        for (const gone of ["main", "develop"])
          gitIn(path, "update-ref", "-d", `refs/remotes/origin/${gone}`)
      }

      yield* client.LinkLocalCheckout({ path })
    }),
})
