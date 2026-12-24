import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { InboxIssue, IssueNeedsYou } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Exit, Match, Predicate } from "effect"
import { ChevronDown, ChevronLeft, ChevronRight, CircleHelp } from "lucide-react"
import { use, useState } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction, ConfirmationActions } from "@/components/ui/confirmation"
import { useAnswerDraft } from "./answerDraft"
import { IssueLinks } from "./glassLinks"
import { issueAskKey } from "./inboxItem"
import { leadRequestsAtom, minimisedAtom, pickedRequestAtom } from "./leadRequests"
import { type Problem, problemOf, problemText } from "./problems"
import { OwnAnswer, RequestCard } from "./RequestCard"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { threadColumn } from "./threadColumn"
import { sendMessageAtom } from "./threadsArea"
import { useSelectedKey } from "./useSelectedKey"

export function IssueReplies({ issue }: { issue: InboxIssue }) {
  const { lead, number, reason } = issue
  const since = DateTime.toEpochMillis(issue.since)
  const atom = sendMessageAtom(lead.id)
  const sending = useAtomValue(atom).waiting
  const send = useAtomSet(atom, { mode: "promiseExit" })
  const [draft, update] = useAnswerDraft(issueAskKey(issue))
  const [sent, setSent] = useState<{ shown: string; since: number } | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const typed = draft.text[0] ?? ""
  const answer = typed.trim()

  const reply = async (shown: string, message: string) => {
    setProblem(null)
    const result = await send({ message, images: [], feedback: [] })

    if (Exit.isFailure(result)) return setProblem(problemOf(result.cause))

    update({ chosen: [], text: [] })
    setSent({ shown, since })
  }

  if (sent?.since === since)
    return (
      <output className="mt-2 block text-xs break-words text-muted-foreground">
        Sent <span className="inline-block max-w-3/5 truncate align-bottom">{sent.shown}</span> to{" "}
        {lead.name}
      </output>
    )

  const replies = Match.valueTags(reason, {
    NeedsYou: ({ choices }) =>
      [...new Set(choices)].map((label) => ({
        label,
        message: `For Issue ${number}, I choose ${label}`,
      })),
    Stalled: () => [
      { label: "Ask again", message: `Please revisit Issue ${number} and update where it stands.` },
    ],
  })

  return (
    <div className="mt-2 flex flex-col gap-2">
      {replies.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {replies.map(({ label, message }) => (
            <Button
              key={label}
              size="sm"
              variant="outline"
              className="h-auto min-h-7 whitespace-normal break-words"
              disabled={sending}
              onClick={() => reply(label, message)}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      {Predicate.isTagged(reason, "NeedsYou") && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void reply(answer, `For Issue ${number}: ${answer}`)
          }}
        >
          <ConfirmationActions>
            <OwnAnswer
              hasChoices={replies.length > 0}
              typed={typed}
              readOnly={sending}
              onType={(text) => update({ ...draft, text: [text] })}
            />
            <ConfirmationAction type="submit" disabled={sending || answer === ""}>
              Answer
            </ConfirmationAction>
          </ConfirmationActions>
        </form>
      )}
      {problem !== null && (
        <p role="alert" className="text-xs text-destructive">
          {problemText(problem)}
        </p>
      )}
    </div>
  )
}

function IssueAsk({ issue, needs }: { issue: InboxIssue; needs: typeof IssueNeedsYou.Type }) {
  const open = use(IssueLinks)
  const { number, title } = issue

  return (
    <div className="text-sm">
      <Button
        variant="bare"
        className="text-left font-medium break-words hover:underline"
        onClick={() => open?.(number)}
      >
        Issue {number} · {title}
      </Button>
      <p className="text-muted-foreground break-words">{needs.what}</p>
      <IssueReplies key={issueAskKey(issue)} issue={issue} />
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
          {issues.map(({ key, issue, needs }) => (
            <div key={key} hidden={key !== current.key} className="shrink-0">
              <IssueAsk issue={issue} needs={needs} />
            </div>
          ))}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
