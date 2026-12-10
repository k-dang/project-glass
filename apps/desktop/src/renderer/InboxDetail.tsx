import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type CheckIn,
  type InboxIssue,
  type InboxMergeAsk,
  type IssueLead,
  type InboxThread,
  type InboxGlobalChat,
  type InboxItem,
  OutsideChoice,
  type OutsideAgentDecision,
  type OutsideAgentRequest,
  type OutsideQuestion,
  type OutsideQuestionAnswer,
  OutsideText,
  type InboxPullRequest,
  referenceKey,
  referenceText,
  shortSha,
} from "@glass/contracts"
import { Link, useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Match } from "effect"
import { Atom } from "effect/reactivity"
import { type ReactNode, useId, useState } from "react"
import { GitPullRequest } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { useMountWatch } from "./rendererEvents"
import { threadColumn } from "./threadColumn"
import { AgentReviewMarkdown } from "./AgentReviewPanel"
import { Backend, backendRuntime } from "./backend"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { ThreadChat, TranscriptProblem } from "./ThreadView"
import { globalChat, globalChatOpenAtom } from "./globalChat"
import { IssueThreads, useOpenIssue } from "./Leads"
import { InboxMerge } from "./InboxMerge"
import { MergeAskReport, ThreadReportCard } from "./Report"
import {
  contextOf,
  failingChecksOf,
  finishedAgentReviewOf,
  type InboxAction,
  ItemIcon,
  Reasons,
  summaryParts,
  titleOf,
  Waited,
} from "./inboxItem"
import { settledProblem } from "./problems"
import { ago } from "./age"
import { CheckList } from "./PullRequestStatus"
import { RequestCard } from "./RequestCard"
import { checksLabels, StatusIcon, warningTone } from "./status"

interface DetailProps<Item> {
  readonly item: Item
  readonly now: Date
  readonly actions: ReadonlyArray<InboxAction>
}

export function InboxDetail(
  props: DetailProps<InboxItem> & { onReadReview: (pullRequest: string) => void },
) {
  const { now, actions } = props

  return Match.valueTags(props.item, {
    Thread: (item) => <ThreadDetail item={item} now={now} actions={actions} />,
    Issue: (item) => <IssueDetail item={item} now={now} actions={actions} />,
    OutsideQuestion: (item) => (
      <OutsideQuestionDetail key={item.id} item={item} now={now} actions={actions} />
    ),
    CheckIn: (item) => <CheckInDetail key={item.id} item={item} now={now} actions={actions} />,
    OutsideAgentRequest: (item) => (
      <OutsideAgentRequestDetail key={item.id} item={item} now={now} actions={actions} />
    ),
    PullRequest: (item) => (
      <PullRequestDetail
        item={item}
        now={now}
        actions={actions}
        onReadReview={props.onReadReview}
      />
    ),
    GlobalChat: (item) => <GlobalChatDetail item={item} now={now} actions={actions} />,
  })
}

const detailWidth = cn(threadColumn, "w-full px-6")

function DetailShell(props: {
  children: ReactNode
  buttons?: ReactNode
  actions: ReadonlyArray<InboxAction>
}) {
  return (
    <article className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <div className={cn(detailWidth, "flex flex-col gap-6 py-10")}>{props.children}</div>
      </div>
      <DetailFooter buttons={props.buttons} actions={props.actions} />
    </article>
  )
}

function DetailFooter(props: { buttons?: ReactNode; actions: ReadonlyArray<InboxAction> }) {
  return (
    <footer className="border-t">
      <div className={cn(detailWidth, "flex min-h-14 flex-wrap items-center gap-2 py-3")}>
        {props.buttons}
        <p className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {props.actions.map(({ key, label }) => (
            <span key={key} className="inline-flex items-center gap-1">
              <Kbd>{key}</Kbd>
              {label}
            </span>
          ))}
        </p>
      </div>
    </footer>
  )
}

function DetailHeader(props: { item: InboxItem; now: Date; meta?: string }) {
  return (
    <header className="flex items-start gap-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-muted-foreground">
        <ItemIcon item={props.item} className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-baseline gap-3">
          <h2 className="min-w-0 flex-1 text-xl leading-tight font-semibold text-pretty break-words">
            {titleOf(props.item)}
          </h2>
          <Waited since={props.item.since} now={props.now} />
        </div>
        <p className="flex flex-wrap items-center gap-1.5 text-sm text-pretty text-muted-foreground">
          {props.meta ?? contextOf(props.item)}
          <Reasons item={props.item} wrap />
        </p>
      </div>
    </header>
  )
}

const answerOutsideQuestionAtom = Atom.family((id: string) =>
  backendRuntime.fn((answer: OutsideQuestionAnswer) =>
    Backend.use((backend) => backend.AnswerOutsideQuestion({ id, answer })),
  ),
)

function OutsideQuestionDetail(props: DetailProps<OutsideQuestion>) {
  const { item } = props
  const answering = answerOutsideQuestionAtom(item.id)
  const sent = useAtomValue(answering)
  const answer = useAtomSet(answering)
  const [choice, setChoice] = useState<string | null>(null)
  const [text, setText] = useState("")
  const textId = useId()
  const choicesId = useId()
  const typed = text.trim()
  const problem = settledProblem(sent)
  const textLabel = item.choices.length > 0 ? "Or type an answer" : "Your answer"

  const submit = () => {
    if (typed !== "") answer(OutsideText.make({ text: typed }))
    else if (choice !== null) answer(OutsideChoice.make({ choice }))
  }

  return (
    <DetailShell actions={props.actions}>
      <DetailHeader item={item} now={props.now} />
      <form
        className="flex flex-col gap-4 rounded-xl border bg-card p-4"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {item.choices.length > 0 && (
          <RadioGroup<string | null>
            aria-labelledby={choicesId}
            value={choice}
            onValueChange={setChoice}
          >
            <span id={choicesId} className="sr-only">
              Choices
            </span>
            {item.choices.map((label) => (
              <Label
                key={label}
                className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 font-normal transition-colors duration-150 ease-out hover:bg-muted/50 has-data-checked:border-primary/60 has-data-checked:bg-primary/5"
              >
                <RadioGroupItem value={label} className="mt-px" />
                <span className="min-w-0 text-pretty break-words">{label}</span>
              </Label>
            ))}
          </RadioGroup>
        )}
        <Label htmlFor={textId} className="sr-only">
          {textLabel}
        </Label>
        <Input
          id={textId}
          placeholder={textLabel}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <div className="flex items-center justify-end gap-3">
          <p className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Kbd>Enter</Kbd>
            sends
          </p>
          <Button type="submit" disabled={sent.waiting || (typed === "" && choice === null)}>
            Send
          </Button>
        </div>
        {problem !== null && (
          <p role="alert" className="text-xs text-destructive">
            {problem.detail}
          </p>
        )}
      </form>
    </DetailShell>
  )
}

const answerOutsideAgentRequestAtom = Atom.family((id: string) =>
  backendRuntime.fn((decision: OutsideAgentDecision) =>
    Backend.use((backend) => backend.AnswerOutsideAgentRequest({ id, decision })),
  ),
)

function OutsideAgentRequestDetail(props: DetailProps<OutsideAgentRequest>) {
  const { item } = props
  const answering = answerOutsideAgentRequestAtom(item.id)
  const sent = useAtomValue(answering)
  const answer = useAtomSet(answering)
  const problem = settledProblem(sent)

  return (
    <DetailShell
      actions={props.actions}
      buttons={
        <>
          <Button disabled={sent.waiting} onClick={() => answer("approve")}>
            Approve
          </Button>
          <Button variant="outline" disabled={sent.waiting} onClick={() => answer("deny")}>
            Deny
          </Button>
        </>
      }
    >
      <DetailHeader item={item} now={props.now} />
      <p className="text-sm text-pretty break-words">
        {item.name} will be able to read your pull requests, to-dos, and agents, start and message
        agents, start a review, and, in the Inbox, ask you a question or ask you to read the changes
        in a folder on this computer. The connection lasts 30 days. You can disconnect it in
        Settings.
      </p>
      <p className="text-sm text-pretty break-words text-muted-foreground">
        Approve only a sign-in you just started.
      </p>
      {problem !== null && (
        <p role="alert" className="text-xs text-destructive">
          {problem.detail}
        </p>
      )}
    </DetailShell>
  )
}

function CheckInDetail(props: DetailProps<CheckIn>) {
  const { item } = props
  const details = summaryParts(item.summary)?.details ?? ""

  return (
    <DetailShell
      actions={props.actions}
      buttons={
        <Link
          to="/inbox/check-ins/$checkInId"
          params={{ checkInId: item.id }}
          className={buttonVariants()}
        >
          Read the changes
        </Link>
      }
    >
      <DetailHeader item={item} now={props.now} />
      {details !== "" && (
        <p className="text-sm whitespace-pre-wrap text-pretty break-words">{details}</p>
      )}
    </DetailShell>
  )
}

function ThreadDetail(props: DetailProps<InboxThread>) {
  const { thread } = props.item
  const atoms = threadAtoms(thread.id)
  const done = props.actions.find(({ key }) => key === "E")

  useMountWatch("InboxThreadDetail", thread.id)

  return (
    <ThreadAtomsContext value={atoms}>
      <article className="flex min-h-0 flex-1 flex-col">
        <div className={cn(detailWidth, "flex flex-col gap-4 pt-6 pb-2")}>
          <DetailHeader item={props.item} now={props.now} />
          <div className="max-h-[40vh] overflow-y-auto empty:hidden">
            <ThreadReportCard threadId={thread.id} />
          </div>
        </div>
        <TranscriptProblem />
        <ThreadChat thread={thread} place="inbox" />
        <DetailFooter
          actions={props.actions}
          buttons={
            <>
              <Link
                to="/threads/$threadId"
                params={{ threadId: thread.id }}
                className={buttonVariants({ variant: "outline" })}
              >
                Open the Thread
              </Link>
              {done === undefined ? null : (
                <Button variant="outline" onClick={done.run}>
                  Done
                </Button>
              )}
            </>
          }
        />
      </article>
    </ThreadAtomsContext>
  )
}

function IssueDetail(props: DetailProps<InboxIssue>) {
  const { lead, number, description, merge } = props.item
  const navigate = useNavigate()

  const openIssue = useOpenIssue(
    lead.id,
    () => void navigate({ to: "/threads/$threadId", params: { threadId: lead.id } }),
  )

  return (
    <DetailShell
      actions={props.actions}
      buttons={
        <>
          {merge?.state === "current" && (
            <InboxMerge merge={merge} pullRequest={merge.pullRequest.ref} />
          )}
          {merge?.state === "changed" && (
            <Link
              to="/reviews/$owner/$repo/$number"
              params={merge.pullRequest.ref}
              className={buttonVariants()}
            >
              Open pull request
            </Link>
          )}
          <Button
            variant={merge === null ? "default" : "outline"}
            onClick={() => openIssue(number)}
          >
            Open {lead.name} at this Issue
          </Button>
        </>
      }
    >
      <DetailHeader item={props.item} now={props.now} />
      <p className="text-sm whitespace-pre-wrap text-pretty break-words">{description}</p>
      {merge !== null && <MergeAsk lead={lead} merge={merge} />}
      <IssueThreads leadId={lead.id} number={number} />
    </DetailShell>
  )
}

function MergeAsk(props: { lead: IssueLead; merge: InboxMergeAsk }) {
  const { pullRequest, revision, state, threadId } = props.merge
  const checks = checksLabels[pullRequest.checks]

  return (
    <section
      aria-label="Pull request to merge"
      className="flex flex-col gap-3 rounded-lg border bg-card px-4 py-3 text-sm"
    >
      <div className="flex flex-col gap-1">
        <div className="flex items-start gap-2">
          <GitPullRequest aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <Link
            to="/reviews/$owner/$repo/$number"
            params={pullRequest.ref}
            className="font-medium text-pretty break-words underline-offset-4 hover:underline"
          >
            {pullRequest.title}
          </Link>
        </div>
        <p className="flex flex-wrap items-center gap-x-1.5 pl-6 text-xs text-muted-foreground">
          <span>
            {referenceText(pullRequest.ref)} at {shortSha(revision.head)}
          </span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1">
            <StatusIcon status={checks} className="size-3.5" />
            Checks {checks.label.toLowerCase()}
          </span>
        </p>
        {state === "changed" && (
          <p className={cn("pl-6 text-xs text-pretty", warningTone)}>
            The PR changed since {props.lead.name} asked. Read what changed in the PR before you
            merge it.
          </p>
        )}
      </div>
      {threadId !== null && <MergeAskReport threadId={threadId} />}
    </section>
  )
}

function GlobalChatDetail(props: DetailProps<InboxGlobalChat>) {
  const open = useAtomSet(globalChatOpenAtom)

  return (
    <DetailShell
      actions={props.actions}
      buttons={<Button onClick={() => open(true)}>Open the Global chat</Button>}
    >
      <DetailHeader item={props.item} now={props.now} />
      <ThreadAtomsContext value={globalChat}>
        {props.item.requests.map((part) => (
          <RequestCard key={part.requestId} part={part} />
        ))}
      </ThreadAtomsContext>
    </DetailShell>
  )
}

function PullRequestDetail(
  props: DetailProps<InboxPullRequest> & { onReadReview: (pullRequest: string) => void },
) {
  const { pullRequest } = props.item
  const review = finishedAgentReviewOf(props.item)
  const done = props.actions.find(({ key }) => key === "E")
  const updated = DateTime.toDateUtc(pullRequest.updatedAt)

  return (
    <DetailShell
      actions={props.actions}
      buttons={
        <>
          <Link
            to="/reviews/$owner/$repo/$number"
            params={pullRequest.ref}
            className={buttonVariants()}
          >
            Open pull request
          </Link>
          {props.item.merge !== null && (
            <InboxMerge merge={props.item.merge} pullRequest={pullRequest.ref} />
          )}
          {review === undefined ? null : (
            <Link
              to="/reviews/$owner/$repo/$number"
              params={pullRequest.ref}
              className={buttonVariants({ variant: "outline" })}
              onClick={() => props.onReadReview(referenceKey(pullRequest.ref))}
            >
              Read Agent review
            </Link>
          )}
          {done === undefined ? null : (
            <Button variant="outline" onClick={done.run}>
              Done
            </Button>
          )}
        </>
      }
    >
      <DetailHeader
        item={props.item}
        now={props.now}
        meta={`${referenceText(pullRequest.ref)} · ${pullRequest.author}${pullRequest.isDraft ? " · Draft" : ""} · Updated ${ago(updated, props.now)}`}
      />
      {review === undefined ? null : (
        <section aria-label="Agent review" className="rounded-lg border bg-card px-4 py-3">
          <AgentReviewMarkdown
            markdown={review.opening}
            className="line-clamp-3 text-muted-foreground [&_strong]:text-foreground"
          />
        </section>
      )}
      <FailingChecks item={props.item} />
      <TriedBy item={props.item} />
    </DetailShell>
  )
}

function TriedBy(props: { item: InboxPullRequest }) {
  const headingId = useId()
  const { triedBy } = props.item

  if (triedBy.length === 0) return null

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1 text-sm">
      <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
        Tried
      </h3>
      <ul className="flex flex-col gap-1">
        {triedBy.map(({ threadId, name }) => (
          <li key={threadId} className="text-muted-foreground">
            <Link
              to="/threads/$threadId"
              params={{ threadId }}
              className="font-medium text-foreground underline underline-offset-4"
            >
              {name}
            </Link>{" "}
            tried and couldn't clear this.
          </li>
        ))}
      </ul>
    </section>
  )
}

const MAX_FAILING_SHOWN = 3

function FailingChecks(props: { item: InboxPullRequest }) {
  const headingId = useId()
  const failing = failingChecksOf(props.item)

  if (failing.length === 0) return null

  const hidden = failing.length - MAX_FAILING_SHOWN

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1 text-sm">
      <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
        Failing checks
      </h3>
      <CheckList checks={failing.slice(0, MAX_FAILING_SHOWN)} />
      {hidden > 0 && <p className="px-1.5 text-xs text-muted-foreground">and {hidden} more</p>}
    </section>
  )
}
