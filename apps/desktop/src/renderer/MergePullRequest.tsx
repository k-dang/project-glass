import { useAtom } from "@effect/atom-react"
import type { MergeAction, PullRequest, Revision } from "@glass/contracts"
import { Exit, Match } from "effect"
import { Atom } from "effect/reactivity"
import { GitMerge, LoaderCircle } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { Backend, backendRuntime } from "./backend"
import { problemOf } from "./problems"

const mergeAtom = Atom.family((pullRequestId: string) =>
  backendRuntime
    .fn((request: { readonly revision: Revision; readonly action: MergeAction }) =>
      Backend.use((backend) => backend.MergePullRequest({ pullRequestId, ...request })),
    )
    .pipe(Atom.keepAlive),
)

const autoMerge = {
  variant: "merge-when-ready",
  label: "Merge when ready",
  sending: "Turning on auto-merge…",
  done: "Auto-merge on",
} as const

const copy = (action: MergeAction) =>
  Match.value(action).pipe(
    Match.tagsExhaustive({
      Merge: () =>
        ({ variant: "merge", label: "Merge", sending: "Merging…", done: "Merged" }) as const,
      MergeWhenReady: () => autoMerge,
      AddToMergeQueue: () =>
        ({
          variant: "merge",
          label: "Add to merge queue",
          sending: "Adding to merge queue…",
          done: "Added to merge queue",
        }) as const,
      AddToMergeQueueWhenReady: () => autoMerge,
    }),
  )

export function MergePullRequest(props: {
  pullRequest: Pick<PullRequest, "id" | "ref" | "mergeAction">
  revision: Revision
  size?: "default" | "sm"
  onReload: (reason: "stale" | "merged") => void
}) {
  const { pullRequest } = props
  const action = pullRequest.mergeAction
  const [{ waiting: sending }, send] = useAtom(mergeAtom(pullRequest.id), { mode: "promiseExit" })
  const [pressed, setPressed] = useState<MergeAction | null>(null)
  const [sent, setSent] = useState<string | null>(null)

  const actionKey = action === null ? null : JSON.stringify(action)

  if (sent !== null && sent !== actionKey) setSent(null)

  if (action === null || sent === actionKey) return null

  const { label, done } = copy(action)
  const shown = copy(sending ? (pressed ?? action) : action)

  const merge = async () => {
    setPressed(action)
    const exit = await send({ revision: props.revision, action })

    if (Exit.isFailure(exit)) {
      const problem = problemOf(exit.cause)

      toast({
        type: "error",
        title: `${problem.title} (#${pullRequest.ref.number})`,
        description: problem.detail,
        ...(problem.fixedByReload && {
          action: {
            label: "Reload",
            onAction: () => props.onReload("stale"),
          },
        }),
      })

      return
    }

    setSent(actionKey)
    toast({ type: "success", title: `${done} #${pullRequest.ref.number}` })
    props.onReload("merged")
  }

  return (
    <Button
      variant={shown.variant}
      size={props.size}
      disabled={sending}
      onClick={() => void merge()}
    >
      {sending ? (
        <LoaderCircle data-icon="inline-start" className="animate-spin" aria-hidden />
      ) : (
        <GitMerge data-icon="inline-start" aria-hidden />
      )}
      {sending ? shown.sending : label}
    </Button>
  )
}
