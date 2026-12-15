import { useAtomSet } from "@effect/atom-react"
import type { MergeAction, PullRequest, Revision } from "@glass/contracts"
import { Exit, Match } from "effect"
import { GitMerge, LoaderCircle } from "lucide-react"
import { type ComponentProps, useState } from "react"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { isMerged, mergeAtom, useMergeStep } from "./mergeSteps"
import { problemOf } from "./problems"

const autoMerge = {
  label: "Merge when ready",
  sending: "Turning on auto-merge…",
  done: "Auto-merge on",
}

const copy = (action: MergeAction) =>
  Match.value(action).pipe(
    Match.tagsExhaustive({
      Merge: () => ({ label: "Merge", sending: "Merging…", done: "Merged" }),
      MergeWhenReady: () => autoMerge,
      AddToMergeQueue: () => ({
        label: "Add to merge queue",
        sending: "Adding to merge queue…",
        done: "Added to merge queue",
      }),
      AddToMergeQueueWhenReady: () => autoMerge,
    }),
  )

export function MergeButton({
  sending = false,
  children,
  ...props
}: Pick<ComponentProps<typeof Button>, "disabled" | "onClick"> & {
  sending?: boolean
  children: string
}) {
  return (
    <Button variant="outline" disabled={sending} {...props}>
      {sending ? (
        <LoaderCircle data-icon="inline-start" className="animate-spin" aria-hidden />
      ) : (
        <GitMerge data-icon="inline-start" aria-hidden />
      )}
      {children}
    </Button>
  )
}

export function MergePullRequest(props: {
  pullRequest: Pick<PullRequest, "id" | "ref" | "mergeAction">
  revision: Revision
  onReload: () => void
}) {
  const { pullRequest } = props
  const action = pullRequest.mergeAction
  const send = useAtomSet(mergeAtom(pullRequest.id), { mode: "promiseExit" })
  const [sent, setSent] = useState<string | null>(null)

  const step = useMergeStep(pullRequest.id)
  const sending = step === "sending"
  const actionKey = action === null ? null : JSON.stringify(action)

  if (sent !== null && sent !== actionKey) setSent(null)

  if (action === null || sent === actionKey || isMerged(step)) return null

  const { label, sending: sendingLabel, done } = copy(action)

  const merge = async () => {
    const exit = await send({ pullRequest: pullRequest.ref, revision: props.revision, action })

    if (Exit.isFailure(exit)) {
      const problem = problemOf(exit.cause)

      toast({
        type: "error",
        title: problem.title,
        description: problem.detail,
        ...(problem.fixedByReload && {
          action: {
            label: "Reload",
            onAction: props.onReload,
          },
        }),
      })

      return
    }

    setSent(actionKey)
    toast({ type: "success", title: `${done} #${pullRequest.ref.number}` })
    props.onReload()
  }

  return (
    <MergeButton sending={sending} onClick={() => void merge()}>
      {sending ? sendingLabel : label}
    </MergeButton>
  )
}
