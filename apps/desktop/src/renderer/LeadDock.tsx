import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { type InboxIssue } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Exit, Predicate } from "effect"
import { ChevronDown, ChevronLeft, ChevronRight, CircleHelp } from "lucide-react"
import { use, useState } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { IssueLinks } from "./glassLinks"
import { leadRequestsAtom, minimisedAtom, pickedRequestAtom } from "./leadRequests"
import { InboxMerge } from "./InboxMerge"
import { PauseAfterMerge } from "./PauseAfterMerge"
import { usePullRequestLabel } from "./pullRequestLabel"
import { RequestCard } from "./RequestCard"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { threadColumn } from "./threadColumn"
import { sendMessageAtom } from "./threadsArea"
import { useSelectedKey } from "./useSelectedKey"

export function IssueReplies({
  issue,
  choices,
  inInbox = false,
}: {
  issue: InboxIssue
  choices: ReadonlyArray<string>
  inInbox?: boolean
}) {
  const atom = sendMessageAtom(issue.lead.id)
  const sending = useAtomValue(atom).waiting
  const send = useAtomSet(atom, { mode: "promiseExit" })
  const [sent, setSent] = useState<string | null>(null)

  const choose = async (choice: string) => {
    const result = await send({
      message: Predicate.isTagged(issue.reason, "Stalled")
        ? `Please revisit Issue ${issue.number} and update where it stands.`
        : `For Issue ${issue.number}, I choose ${choice}`,
      images: [],
      feedback: [],
    })

    if (Exit.isSuccess(result)) setSent(choice)
  }

  if (sent !== null)
    return (
      <output className="mt-2 block text-xs text-muted-foreground">
        Sent {sent} to {issue.lead.name}
      </output>
    )

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {[...new Set(choices)].map((choice) => (
        <Button
          key={choice}
          size="sm"
          variant="outline"
          className="h-auto min-h-7 whitespace-normal break-words"
          disabled={sending}
          onClick={() => choose(choice)}
        >
          {choice}
        </Button>
      ))}
      {!inInbox && <span className="text-xs text-muted-foreground">or reply below</span>}
    </div>
  )
}

function IssueAsk({ issue, onMergeFailed }: { issue: InboxIssue; onMergeFailed: () => void }) {
  const label = usePullRequestLabel(issue.lead.id)
  const open = use(IssueLinks)
  const { merge, reason, number, title } = issue

  const ref = Predicate.isTagged(reason, "NeedsYou")
    ? reason.merge?.pullRequest
    : reason.review?.pullRequest

  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <div className="min-w-0 flex-1">
        <Button
          variant="bare"
          className="text-left font-medium break-words hover:underline"
          onClick={() => open?.(number)}
        >
          Issue {number} · {title}
        </Button>
        {Predicate.isTagged(reason, "NeedsYou") && (
          <p className="text-muted-foreground break-words">{reason.what}</p>
        )}
        {Predicate.isTagged(reason, "NeedsYou") &&
          !reason.merge &&
          (reason.choices ? (
            <IssueReplies
              key={DateTime.toEpochMillis(issue.since)}
              issue={issue}
              choices={reason.choices}
            />
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">
              Reply to {issue.lead.name} in the message box below.
            </p>
          ))}
        {Predicate.isTagged(reason, "Stalled") && reason.review && (
          <>
            <p className="text-muted-foreground">
              {reason.review.closed
                ? "PR closed without merging."
                : "The review ended without a decision."}
            </p>
            <IssueReplies
              key={DateTime.toEpochMillis(issue.since)}
              issue={issue}
              choices={["Ask again"]}
            />
          </>
        )}
        {ref && (
          <Link
            to="/reviews/$owner/$repo/$number"
            params={ref}
            className="text-xs text-info hover:underline"
          >
            {merge ? "Review" : "Open"} {label(ref)}
          </Link>
        )}
      </div>
      {merge !== null && <InboxMerge merge={merge} onFailed={onMergeFailed} />}
    </div>
  )
}

export function LeadDock({ leadId }: { leadId: string }) {
  const { requests, issues, asks } = useAtomValue(leadRequestsAtom(leadId))
  const [minimised, setMinimised] = useAtom(minimisedAtom(leadId))
  const keys = asks.map((ask) => ask.key)
  const [selectedKey, select] = useSelectedKey(pickedRequestAtom(leadId), keys)
  const index = asks.findIndex((ask) => ask.key === selectedKey)
  const current = asks[index]

  const canStep = !minimised && asks.length > 1
  const step = (by: number) => select(keys[(index + by + keys.length) % keys.length] ?? null)

  if (!current) return null

  return (
    <div className="-mb-px px-6">
      <Collapsible
        open={!minimised}
        onOpenChange={(open) => setMinimised(!open)}
        className={cn(threadColumn, "rounded-t-xl border bg-card")}
        render={<section />}
        aria-label="Lead requests"
      >
        <div className="relative flex h-9 items-center gap-1 px-3 text-xs text-muted-foreground">
          {minimised && <CircleHelp aria-hidden className="mr-1 size-3.5 text-modified" />}
          <span className="flex-1 font-medium">Needs you</span>
          {canStep && (
            <Button
              size="icon-xs"
              variant="ghost"
              className="z-10"
              aria-label="Previous request"
              onClick={() => step(-1)}
            >
              <ChevronLeft />
            </Button>
          )}
          <span aria-live="polite" className="tabular-nums">
            {index + 1}/{asks.length}
          </span>
          {canStep && (
            <Button
              size="icon-xs"
              variant="ghost"
              className="z-10"
              aria-label="Next request"
              onClick={() => step(1)}
            >
              <ChevronRight />
            </Button>
          )}
          <CollapsibleTrigger
            aria-label="Needs you"
            className="group flex size-6 items-center justify-center rounded-t-xl outline-none after:absolute after:inset-0 after:rounded-t-xl hover:text-foreground focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            <ChevronDown aria-hidden className="size-3.5 rotate-180 group-data-open:rotate-0" />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent
          keepMounted
          className="flex max-h-[max(38vh,18rem)] flex-col overflow-y-auto px-3 pb-3"
        >
          <PauseAfterMerge>
            {requests.map(({ key, thread, part }) => (
              <div key={key} hidden={key !== current.key} className="flex min-h-0 flex-col">
                <div className="mb-2 flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                  <Link
                    to="/threads/$threadId"
                    params={{ threadId: thread.id }}
                    className="truncate font-medium text-foreground hover:underline"
                  >
                    {thread.name}
                  </Link>
                  {thread.issue !== null && <span>Issue {thread.issue}</span>}
                </div>
                <ThreadAtomsContext value={threadAtoms(thread.id)}>
                  <RequestCard part={part} flat className="min-h-0" />
                </ThreadAtomsContext>
              </div>
            ))}
            {issues.map(({ key, issue }) =>
              key !== current.key && issue.merge ? null : (
                <div key={key} hidden={key !== current.key} className="shrink-0">
                  <IssueAsk issue={issue} onMergeFailed={() => select(key)} />
                </div>
              ),
            )}
          </PauseAfterMerge>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
