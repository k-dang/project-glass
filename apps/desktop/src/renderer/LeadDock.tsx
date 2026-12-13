import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { type InboxIssue, type Thread } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Exit, Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react"
import { use, useState } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { IssueLinks } from "./glassLinks"
import { leadRequestsAtom } from "./leadRequests"
import { InboxMerge } from "./InboxMerge"
import { RequestCard } from "./RequestCard"
import { isBusy, StandingIcon, standingsAtom, workingLook } from "./standing"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { threadColumn } from "./threadColumn"
import { sendMessageAtom, threadsAtom } from "./threadsArea"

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

function IssueAsk({ issue }: { issue: InboxIssue }) {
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
            {merge ? "Review" : "Open"} #{ref.number}
          </Link>
        )}
      </div>
      {merge !== null && <InboxMerge merge={merge} pullRequest={merge.pullRequest.ref} />}
    </div>
  )
}

function ThreadName({ thread }: { thread: Thread }) {
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: thread.id }}
      className="truncate font-medium text-foreground hover:underline"
    >
      {thread.name}
    </Link>
  )
}

export function LeadDock({ leadId }: { leadId: string }) {
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const standing = useAtomValue(standingsAtom)

  const working = threads.filter(
    (thread) => thread.startedBy === leadId && isBusy(standing(thread.id)),
  )

  const { requests, issues, asks } = useAtomValue(leadRequestsAtom(leadId))
  const [selected, select] = useState<string | null>(null)

  const index = Math.max(
    0,
    asks.findIndex((ask) => ask.key === selected),
  )

  const current = asks[index]

  const step = (by: number) => {
    const ask = asks.at((index + by) % asks.length)

    if (ask !== undefined) select(ask.key)
  }

  if (working.length === 0 && !current) return null

  return (
    <div className="shrink-0 px-6 pt-2">
      <div className={cn(threadColumn, "flex flex-col gap-2")}>
        {working.length > 0 && (
          <section
            aria-label="Working Threads"
            className="flex items-center gap-2 text-xs text-muted-foreground"
          >
            <StandingIcon look={workingLook} /> Working
            <div className="flex min-w-0 gap-3 overflow-x-auto [&_a]:max-w-56 [&_a]:shrink-0">
              {working.map((thread) => (
                <ThreadName key={thread.id} thread={thread} />
              ))}
            </div>
          </section>
        )}
        {current && (
          <Collapsible
            defaultOpen
            className="rounded-xl border bg-card"
            render={<section />}
            aria-label="Lead requests"
          >
            <div className="flex items-center gap-1 px-3 py-1.5 text-xs">
              <CollapsibleTrigger className="group flex flex-1 items-center gap-2 font-medium">
                <ChevronDown aria-hidden className="size-3.5 -rotate-90 group-data-open:rotate-0" />
                Needs you
                <span aria-live="polite" className="text-muted-foreground tabular-nums">
                  {index + 1} of {asks.length}
                </span>
              </CollapsibleTrigger>
              {asks.length > 1 && (
                <>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Previous request"
                    onClick={() => step(-1)}
                  >
                    <ChevronLeft />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Next request"
                    onClick={() => step(1)}
                  >
                    <ChevronRight />
                  </Button>
                </>
              )}
            </div>
            <CollapsibleContent keepMounted className="max-h-[38vh] overflow-y-auto px-3 pb-3">
              {requests.map(({ key, thread, part }) => (
                <div key={key} hidden={key !== current.key}>
                  <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                    <ThreadName thread={thread} />
                    {thread.issue !== null && <span>Issue {thread.issue}</span>}
                  </div>
                  <ThreadAtomsContext value={threadAtoms(thread.id)}>
                    <RequestCard part={part} />
                  </ThreadAtomsContext>
                </div>
              ))}
              {issues.map(({ key, issue }) =>
                key !== current.key && issue.merge ? null : (
                  <div key={key} hidden={key !== current.key}>
                    <IssueAsk issue={issue} />
                  </div>
                ),
              )}
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  )
}
