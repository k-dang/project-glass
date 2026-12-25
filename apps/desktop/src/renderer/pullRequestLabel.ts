import { useAtomValue } from "@effect/atom-react"
import { githubCheckoutOf, type PullRequestRef, repositoryKey } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { repositoryLabeller } from "./PullRequestRow"
import { threadsAtom } from "./threadsArea"

export const usePullRequestLabel = (leadId: string | null) => {
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const home = threads.find(({ id }) => id === leadId)?.checkout?.repository

  const repositoryLabel = repositoryLabeller(
    threads.flatMap((thread) => githubCheckoutOf(thread)?.repository ?? []),
  )

  return (ref: PullRequestRef) =>
    home !== undefined && repositoryKey(home) === repositoryKey(ref)
      ? `#${ref.number}`
      : `${repositoryLabel(ref)}#${ref.number}`
}
