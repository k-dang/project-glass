import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { NeedsYouIssue } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Exit, Match, Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react"
import { use } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction, ConfirmationActions } from "@/components/ui/confirmation"
import { Age } from "./age"
import { AnswerDraftsContext } from "./answerDraft"
import { Backend, backendRuntime } from "./backend"
import { IssueLinks } from "./glassLinks"
import { leadRequestsAtom, minimisedAtom, pickedRequestAtom } from "./leadRequests"
import { issueAskKey, needsYouDraftsAtom } from "./needsYou"
import { planReplies } from "./Plan"
import { problemText, settledProblem } from "./problems"
import { OwnAnswer, RequestCard } from "./RequestCard"
import { StandingIcon, stalledLook, waitingLook } from "./standing"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { threadColumn } from "./threadColumn"
import { useSelectedKey } from "./useSelectedKey"

const draftEditsAtom = Atom.family((_askKey: string) => Atom.make(0).pipe(Atom.keepAlive))

const sentIssueAnswerAtom = Atom.family((_askKey: string) =>
  Atom.make<{ shown: string; since: number } | null>(null).pipe(Atom.keepAlive),
)

const answerIssueAtom = Atom.family((_askKey: string) =>
  backendRuntime.fn(({ leadId, message }: { leadId: string; message: string }) =>
    Backend.use((backend) =>
      backend.SendMessage({
        messageId: crypto.randomUUID(),
        threadId: leadId,
        message,
        images: [],
        feedback: [],
      }),
    ),
  ),
)

export function IssueReplies({ issue }: { issue: NeedsYouIssue }) {
  const { lead, number, reason } = issue
  const askKey = issueAskKey(issue)
  const since = DateTime.toEpochMillis(issue.since)
  const atom = answerIssueAtom(askKey)
  const result = useAtomValue(atom)
  const problem = settledProblem(result)
  const send = useAtomSet(atom, { mode: "promiseExit" })
  const drafts = useAtomValue(needsYouDraftsAtom)
  const [, bump] = useAtom(draftEditsAtom(askKey))
  const [sent, setSent] = useAtom(sentIssueAnswerAtom(askKey))
  const typed = drafts.get(askKey)?.text[0] ?? ""

  const type = (text: string) => {
    drafts.set(askKey, { chosen: [], text: [text] })
    bump((n) => n + 1)
  }

  const answer = typed.trim()

  const reply = async (shown: string, message: string) => {
    const exit = await send({ leadId: lead.id, message })

    if (Exit.isFailure(exit)) return

    type("")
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
    NeedsYou: ({ choices, plan }) =>
      plan
        ? planReplies(number, plan)
        : [...new Set(choices)].map((label) => ({
            label,
            message: `For Issue ${number}, I choose ${label}`,
            recommended: false,
          })),
    Stalled: () => [
      {
        label: "Ask again",
        message: `Please revisit Issue ${number} and update where it stands.`,
        recommended: false,
      },
    ],
  })

  return (
    <div className="mt-2 flex flex-col gap-2">
      {replies.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {replies.map(({ label, message, recommended }) => (
            <Button
              key={label}
              size="sm"
              variant={recommended ? "default" : "outline"}
              className="h-auto min-h-7 whitespace-normal break-words"
              disabled={result.waiting}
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
              readOnly={result.waiting}
              onType={type}
            />
            <ConfirmationAction type="submit" disabled={result.waiting || answer === ""}>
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

function IssueAsk({ issue }: { issue: NeedsYouIssue }) {
  const open = use(IssueLinks)
  const { number, title, reason } = issue
  const name = `Issue ${number} · ${title}`

  return (
    <div className="text-sm">
      {open === null ? (
        <p className="font-medium break-words">{name}</p>
      ) : (
        <Button
          variant="bare"
          className="text-left font-medium break-words hover:underline"
          onClick={() => open(number)}
        >
          {name}
        </Button>
      )}
      <p className="text-muted-foreground break-words">
        {Predicate.isTagged(reason, "NeedsYou") ? (
          reason.what
        ) : (
          <>
            <StandingIcon look={stalledLook} className="mr-1.5 inline align-[-0.125em]" />
            <span className={cn("font-medium", stalledLook.tone)}>{stalledLook.label}</span>
            {" · "}
            <Age at={issue.since} className="tabular-nums" />
            {" · Nothing is working on this Issue."}
          </>
        )}
      </p>
      <IssueReplies key={issueAskKey(issue)} issue={issue} />
    </div>
  )
}

export function LeadDock({ leadId }: { leadId: string }) {
  const drafts = useAtomValue(needsYouDraftsAtom)
  const { requests, issues, asks, waiting } = useAtomValue(leadRequestsAtom(leadId))
  const [minimised, setMinimised] = useAtom(minimisedAtom(leadId))
  const keys = asks.map((ask) => ask.key)
  const [selectedKey, select] = useSelectedKey(pickedRequestAtom(leadId), keys)
  const index = asks.findIndex((ask) => ask.key === selectedKey)
  const current = asks[index]

  const canStep = !minimised && asks.length > 1
  const step = (by: number) => select(keys[(index + by + keys.length) % keys.length] ?? null)

  if (!current) return null

  return (
    <div data-slot="lead-dock" className="-mb-px px-6">
      <Collapsible
        open={!minimised}
        onOpenChange={(open) => setMinimised(!open)}
        className={cn(threadColumn, "rounded-t-xl border bg-card")}
        render={<section />}
        aria-label="Lead requests"
      >
        <div className="relative flex h-9 items-center gap-1 px-3 text-xs text-muted-foreground">
          {minimised && (
            <StandingIcon look={waiting === 0 ? stalledLook : waitingLook} className="mr-1" />
          )}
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
                <AnswerDraftsContext value={{ conversation: thread.id, drafts }}>
                  <RequestCard part={part} flat className="min-h-0" />
                </AnswerDraftsContext>
              </ThreadAtomsContext>
            </div>
          ))}
          {issues.map(({ key, issue }) => (
            <div key={key} hidden={key !== current.key} className="shrink-0">
              <IssueAsk issue={issue} />
            </div>
          ))}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
