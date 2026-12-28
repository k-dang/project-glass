import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { type FollowedRepository, repositoryKey } from "@glass/contracts"
import { Effect } from "effect"
import { Atom } from "effect/reactivity"
import { Backend, type BackendError, backendRuntime } from "./backend"
import { settledProblem } from "./problems"
import { noteSaved, readAgain, savedSetting } from "./savedSetting"

interface RepositoryChange {
  readonly target: string
  readonly save: Effect.Effect<ReadonlyArray<FollowedRepository>, BackendError, Backend>
}

const typedTarget = "typed"

export const repositoriesAtom = savedSetting(
  Backend.use((backend) => backend.ListFollowedRepositories()),
).pipe(Atom.keepAlive)

const repositoryInputAtom = Atom.make("").pipe(Atom.keepAlive)

const changeTargetAtom = Atom.make("").pipe(Atom.keepAlive)

const changeAtom = backendRuntime
  .fn((change: RepositoryChange, get) =>
    Effect.sync(() => get.set(changeTargetAtom, change.target)).pipe(
      Effect.andThen(change.save),
      Effect.tap(() => readAgain(get, repositoriesAtom)),
      Effect.tap(() => noteSaved(get)),
      Effect.tap(() =>
        Effect.sync(() => {
          if (change.target === typedTarget) get.set(repositoryInputAtom, "")
        }),
      ),
    ),
  )
  .pipe(Atom.keepAlive)

const followInput = (input: string) => Backend.use((backend) => backend.FollowRepository({ input }))

export function useFollowedRepositories() {
  const [input, setInput] = useAtom(repositoryInputAtom)
  const change = useAtomValue(changeAtom)
  const target = useAtomValue(changeTargetAtom)
  const save = useAtomSet(changeAtom)

  const run = (next: RepositoryChange) => {
    if (!change.waiting) save(next)
  }

  return {
    input,
    setInput,
    saving: change.waiting,
    savingTyped: change.waiting && target === typedTarget,
    isSaving: (repository: FollowedRepository) =>
      change.waiting && target === repositoryKey(repository),
    problem: settledProblem(change),
    followTyped: () => run({ target: typedTarget, save: followInput(input) }),
    follow: (repository: FollowedRepository) =>
      run({
        target: repositoryKey(repository),
        save: followInput(`${repository.owner}/${repository.repo}`),
      }),
    unfollow: (repository: FollowedRepository) =>
      run({
        target: repositoryKey(repository),
        save: Backend.use((backend) => backend.UnfollowRepository({ repository })),
      }),
  }
}
