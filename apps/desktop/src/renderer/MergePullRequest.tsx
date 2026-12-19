import { useAtom } from "@effect/atom-react"
import type { MergeAction, PullRequest, Revision } from "@glass/contracts"
import { Exit, Match } from "effect"
import { GitMerge, LoaderCircle } from "lucide-react"
import { type ComponentProps, useState } from "react"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { mergeAtom } from "./merges"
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
    <Button variant="outline" className="inert:opacity-50" disabled={sending} {...props}>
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
  onReload: (reason: "stale" | "merged") => void
  onFailed?: () => void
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

  const merge = async () => {
    setPressed(action)
    const exit = await send({ pullRequest: pullRequest.ref, revision: props.revision, action })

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
      props.onFailed?.()

      return
    }

    setSent(actionKey)
    toast({ type: "success", title: `${done} #${pullRequest.ref.number}` })
    props.onReload("merged")
  }

  return (
    <MergeButton sending={sending} onClick={() => void merge()}>
      {sending ? copy(pressed ?? action).sending : label}
    </MergeButton>
  )
}
