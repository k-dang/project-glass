import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  picturesOf,
  type Report as WrittenReport,
  type Thread,
  type ThreadReport,
} from "@glass/contracts"
import { Link, useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { Exit, Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  ChevronUp,
  CircleCheck,
  CircleDashed,
  CircleDot,
  MessageSquareText,
  Pin,
} from "lucide-react"
import { type ReactNode, use, useState } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Age } from "./age"
import { Backend, backendRuntime } from "./backend"
import { IssueLinks } from "./glassLinks"
import { highlightCount, useHighlights } from "./HighlightsPane"
import { createImageViewer, ImageViewer, type ImageViewerController } from "./ImageViewer"
import { lookedKey } from "./leadRequests"
import { leadRow } from "./Leads"
import { plural } from "./plural"
import { problemText, settledProblem } from "./problems"
import { requestedPaneAtom } from "./sidePanelState"
import { Pictures, threadReportAtom, verdictOf } from "./Report"
import { busyThreadsAtom, settledThreadsAtom } from "./standing"
import { checksLabels, closedLabel, mergedLabel, StatusIcon, type StatusLabel } from "./status"
import { currentPullRequest, useOpenPullRequest, useThreadPullRequests } from "./ThreadPullRequest"

const readMarks = (threadId: string): ReadonlyArray<string> => {
  const saved: unknown = JSON.parse(localStorage.getItem(lookedKey(threadId)) ?? "[]")

  return Array.isArray(saved) ? saved.filter(Predicate.isString) : []
}

const lookedAtAtom = Atom.family((threadId: string) =>
  Atom.writable(
    () => readMarks(threadId),
    (ctx, mark: string) => {
      const marks = [...readMarks(threadId).filter((one) => one !== mark), mark]
      localStorage.setItem(lookedKey(threadId), JSON.stringify(marks))
      ctx.setSelf(marks)
    },
  ).pipe(Atom.keepAlive),
)

const markOf = (report: ThreadReport) =>
  Predicate.isTagged(report, "Written")
    ? `${report.report.writtenAt.epochMilliseconds}${report.outdated ? ":outdated" : ""}`
    : "no-report"

const useLooked = (threadId: string, report: ThreadReport) => {
  const [marks, mark] = useAtom(lookedAtAtom(threadId))

  return [marks.includes(markOf(report)), () => mark(markOf(report))] as const
}

export interface ThreadResult {
  readonly thread: Thread
  readonly report: ThreadReport
}

const writtenAt = ({ report }: ThreadResult) =>
  Predicate.isTagged(report, "Written") ? report.report.writtenAt.epochMilliseconds : 0

const resultsOfAtom = Atom.family((ids: string) =>
  Atom.make((get) =>
    ids
      .split(",")
      .filter((id) => id.length > 0)
      .flatMap((id) =>
        Option.match(AsyncResult.value(get(threadReportAtom(id))), {
          onNone: () => [],
          onSome: (report) => (report === null ? [] : [{ id, report }]),
        }),
      ),
  ),
)

const useResults = (threads: ReadonlyArray<Thread>): ReadonlyArray<ThreadResult> => {
  const results = useAtomValue(resultsOfAtom(threads.map(({ id }) => id).join(",")))

  return results.flatMap(({ id, report }) => {
    const thread = threads.find((one) => one.id === id)

    return thread === undefined ? [] : [{ thread, report }]
  })
}

const lookedAtAllAtom = Atom.make((get) => (results: ReadonlyArray<ThreadResult>) => {
  const busy = get(busyThreadsAtom)
  const settled = get(settledThreadsAtom)

  return results.filter(
    ({ thread, report }) =>
      !busy.has(thread.id) &&
      !settled.has(thread.id) &&
      !get(lookedAtAtom(thread.id)).includes(markOf(report)),
  )
})

const newestFirst = (results: ReadonlyArray<ThreadResult>) =>
  results.toSorted((one, other) => writtenAt(other) - writtenAt(one))

export interface ResultToLookAt extends ThreadResult {
  readonly onIssuePage: boolean
}

export const useResultsToLookAt = (
  threads: ReadonlyArray<Thread>,
): ReadonlyArray<ResultToLookAt> => {
  const all = newestFirst(useResults(threads))
  const shownOn = (issue: number) => all.find(({ thread }) => thread.issue === issue)?.thread.id

  return useAtomValue(lookedAtAllAtom)(all).map((result) => ({
    ...result,
    onIssuePage: result.thread.issue !== null && shownOn(result.thread.issue) === result.thread.id,
  }))
}

export const useLatestResult = (threads: ReadonlyArray<Thread>) =>
  newestFirst(useResults(threads)).at(0)

const usePullRequestLook = (threadId: string) => {
  const pullRequest = currentPullRequest(useThreadPullRequests(threadId))

  if (pullRequest === undefined) return null

  const look: StatusLabel = Match.valueTags(pullRequest.state, {
    Open: ({ checks, mergeConflict }) => ({
      ...checksLabels[checks],
      label:
        checks !== "unavailable"
          ? `CI ${checksLabels[checks].label.toLowerCase()}`
          : mergeConflict === null
            ? "CI not read yet"
            : "No CI checks",
    }),
    Merged: () => mergedLabel,
    Closed: () => closedLabel,
  })

  const attention =
    Predicate.isTagged(pullRequest.state, "Open") &&
    (pullRequest.state.checks === "failing" || pullRequest.state.checks === "running")

  return { pullRequest, look, attention }
}

const gapSentForAtom = Atom.family((_threadId: string) =>
  Atom.make<ReadonlyArray<number>>([]).pipe(Atom.keepAlive),
)

const coverGapAtom = Atom.family((_threadId: string) =>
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

const gapMessage = (thread: Thread, report: WrittenReport) =>
  [
    `Cover the gaps ${thread.name}${thread.issue === null ? "" : ` (Issue ${thread.issue})`} left in its Report:`,
    ...report.unchecked.map(({ claim, why }) => `- ${claim}: ${why}`),
  ].join("\n")

function CoverTheGap(props: { thread: Thread; report: WrittenReport }) {
  const { thread, report } = props
  const atom = coverGapAtom(thread.id)
  const result = useAtomValue(atom)
  const problem = settledProblem(result)
  const send = useAtomSet(atom, { mode: "promiseExit" })
  const [sentFor, setSentFor] = useAtom(gapSentForAtom(thread.id))

  if (thread.startedBy === null || report.unchecked.length === 0) return null

  const leadId = thread.startedBy

  if (sentFor.includes(report.writtenAt.epochMilliseconds))
    return <output className="text-xs text-muted-foreground">Asked the Lead to cover it</output>

  return (
    <>
      <Button
        variant="link"
        size="xs"
        className="h-auto px-0"
        disabled={result.waiting}
        onClick={async () => {
          const exit = await send({ leadId, message: gapMessage(thread, report) })

          if (Exit.isSuccess(exit)) setSentFor([...sentFor, report.writtenAt.epochMilliseconds])
        }}
      >
        <MessageSquareText aria-hidden />
        Cover the gap
      </Button>
      {problem !== null && (
        <span role="alert" className="text-xs text-deleted">
          {problemText(problem)}
        </span>
      )}
    </>
  )
}

function OpenPullRequest(props: { threadId: string }) {
  const pullRequest = currentPullRequest(useThreadPullRequests(props.threadId))
  const open = useOpenPullRequest()

  return (
    pullRequest !== undefined && (
      <Button variant="outline" size="xs" onClick={() => open(pullRequest.ref)}>
        Open PR
      </Button>
    )
  )
}

function LooksGood(props: { onLooked: () => void }) {
  return (
    <Button variant="outline" size="xs" onClick={props.onLooked}>
      <CircleCheck aria-hidden />
      Looks good
    </Button>
  )
}

export function HighlightsLink(props: { threadId: string }) {
  const count = highlightCount(useHighlights(props.threadId))
  const navigate = useNavigate()
  const request = useAtomSet(requestedPaneAtom(props.threadId))

  if (count === 0) return null

  return (
    <Button
      variant="link"
      size="xs"
      className="px-0"
      onClick={() => {
        request({ kind: "highlights" })
        void navigate({ to: "/threads/$threadId", params: { threadId: props.threadId } })
      }}
    >
      <Pin aria-hidden />
      {plural(count, "highlight")}
    </Button>
  )
}

function CheckedList(props: { report: WrittenReport; viewer: ImageViewerController }) {
  return (
    <ul aria-label="Checked" className="flex flex-col gap-2">
      {props.report.checked.map((claim, index) => (
        <li key={index} className="flex gap-2">
          <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-added" />
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-pretty break-words">{claim.claim}</span>
            <span className="text-xs text-pretty break-words text-muted-foreground">
              {claim.how}
            </span>
            {picturesOf(claim).length > 0 && <Pictures claim={claim} viewer={props.viewer} small />}
          </div>
        </li>
      ))}
    </ul>
  )
}

function GapList(props: { report: WrittenReport }) {
  return (
    <ul aria-label="Not checked" className="flex flex-col gap-2">
      {props.report.unchecked.map(({ claim, why }, index) => (
        <li key={index} className="flex gap-2">
          <CircleDashed aria-hidden className="mt-0.5 size-4 shrink-0 text-modified" />
          <div className="flex min-w-0 flex-col">
            <span className="text-pretty break-words">{claim}</span>
            <span className="text-xs text-pretty break-words text-muted-foreground">{why}</span>
          </div>
        </li>
      ))}
    </ul>
  )
}

function FirstPicture(props: { report: WrittenReport; viewer: ImageViewerController }) {
  const claim = props.report.checked.find((one) => picturesOf(one).length > 0)

  return claim !== undefined && <Pictures claim={claim} viewer={props.viewer} />
}

function Lines(props: { thread: Thread; report: WrittenReport }) {
  const { checked, unchecked } = props.report

  return (
    <ul aria-label="What the agent did" className="flex flex-col gap-1">
      {checked.map(({ claim, how }, index) => (
        <li key={`checked-${index}`} className="flex gap-2">
          <CircleCheck aria-label="Checked" className="mt-0.5 size-3.5 shrink-0 text-added" />
          <span className="min-w-0 text-pretty break-words">
            {claim} <span className="text-xs text-muted-foreground">· {how}</span>
          </span>
        </li>
      ))}
      {unchecked.map(({ claim, why }, index) => (
        <li key={`gap-${index}`} className="flex gap-2">
          <CircleDashed
            aria-label="Not checked"
            className="mt-0.5 size-3.5 shrink-0 text-modified"
          />
          <span className="min-w-0 text-pretty break-words">
            Not checked: {claim} <span className="text-xs text-muted-foreground">· {why}</span>
          </span>
        </li>
      ))}
      {unchecked.length > 0 && (
        <li className="pl-5.5">
          <CoverTheGap thread={props.thread} report={props.report} />
        </li>
      )}
    </ul>
  )
}

function FailingChecks(props: { threadId: string }) {
  const ci = usePullRequestLook(props.threadId)

  return (
    ci?.attention === true && (
      <p className={cn("flex items-center gap-1.5 text-xs font-medium", ci.look.tone)}>
        <StatusIcon status={ci.look} className="size-3.5" />
        {ci.look.label}
      </p>
    )
  )
}

function ResultBody(props: { thread: Thread; report: WrittenReport }) {
  const { thread, report } = props
  const [viewer] = useState(createImageViewer)

  return (
    <>
      <p className="line-clamp-4 whitespace-pre-wrap text-pretty break-words">{report.changed}</p>
      <FirstPicture report={report} viewer={viewer} />
      <Lines thread={thread} report={report} />
      <ImageViewer controller={viewer} />
    </>
  )
}

export function ResultCard(props: { thread: Thread; report: ThreadReport }) {
  const { thread, report } = props
  const [looked, markLooked] = useLooked(thread.id, report)
  const [unfolded, setUnfolded] = useState(false)
  const openIssue = use(IssueLinks)
  const verdict = verdictOf(report)

  const issue = thread.issue

  const title = (
    <span className="flex min-w-0 items-center gap-1 truncate">
      <Link
        to="/threads/$threadId"
        params={{ threadId: thread.id }}
        className="min-w-0 truncate font-medium hover:underline"
      >
        {thread.name}
      </Link>
      {issue !== null && (
        <>
          <span className="text-muted-foreground">·</span>
          {openIssue === null ? (
            <span className="text-muted-foreground">Issue {issue}</span>
          ) : (
            <Button
              variant="link"
              size="xs"
              className="h-auto px-0 text-sm font-normal text-muted-foreground"
              onClick={() => openIssue(issue)}
            >
              Issue {issue}
            </Button>
          )}
        </>
      )}
    </span>
  )

  const open = !looked || unfolded

  return (
    <Collapsible open={open} onOpenChange={setUnfolded}>
      <CollapsibleContent
        render={<article />}
        aria-label={`Result of ${thread.name}`}
        className="flex flex-col gap-3 rounded-lg border bg-card p-3 text-sm"
      >
        <header className="flex items-center gap-2">
          <verdict.icon
            aria-hidden
            className={cn("size-4 shrink-0", verdict.warns ? "text-modified" : "text-added")}
          />
          {title}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {Predicate.isTagged(report, "Written") && (
              <span className="text-xs text-muted-foreground">
                {report.outdated && <span className="text-modified">Outdated · </span>}
                <Age at={report.report.writtenAt} className="" />
              </span>
            )}
            {looked && (
              <CollapsibleTrigger
                aria-label="Collapse result"
                title="Collapse result"
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="-my-1 -mr-1 text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted aria-expanded:hover:text-foreground"
                  />
                }
              >
                <ChevronUp aria-hidden />
              </CollapsibleTrigger>
            )}
          </div>
        </header>
        {Predicate.isTagged(report, "Written") ? (
          <ResultBody thread={thread} report={report.report} />
        ) : (
          <p className="text-pretty text-muted-foreground">
            The agent changed files without writing a Report.
          </p>
        )}
        <FailingChecks threadId={thread.id} />
        <div className="flex flex-wrap items-center gap-1.5">
          <OpenPullRequest threadId={thread.id} />
          {!looked && <LooksGood onLooked={markLooked} />}
        </div>
      </CollapsibleContent>
      {!open && (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CircleCheck aria-hidden className="size-3.5 shrink-0 text-added" />
          <span className="shrink-0">Looked at</span>
          {title}
          <CollapsibleTrigger render={<Button variant="link" size="xs" className="px-0" />}>
            Show result
          </CollapsibleTrigger>
        </div>
      )}
    </Collapsible>
  )
}

function Step(props: { label: string; look: "done" | "gap" | "you"; children: ReactNode }) {
  const Icon = { done: CircleCheck, gap: CircleDashed, you: CircleDot }[props.look]
  const tone = { done: "text-added", gap: "text-modified", you: "text-info" }[props.look]

  return (
    <li aria-label={props.label} className="flex gap-2.5">
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", tone)} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h4 className="text-xs font-medium text-muted-foreground">{props.label}</h4>
        {props.children}
      </div>
    </li>
  )
}

function Decide(props: { result: ThreadResult }) {
  const { thread, report } = props.result
  const [looked, markLooked] = useLooked(thread.id, report)
  const ci = usePullRequestLook(thread.id)

  return (
    <Step label="You decide" look={looked ? "done" : "you"}>
      {ci !== null && (
        <p className={cn("flex items-center gap-1.5 text-sm", ci.look.tone)}>
          <StatusIcon status={ci.look} className="size-3.5" />
          {ci.look.label}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <OpenPullRequest threadId={thread.id} />
        {looked ? (
          <span className="text-xs text-muted-foreground">You looked at this result</span>
        ) : (
          <LooksGood onLooked={markLooked} />
        )}
        <HighlightsLink threadId={thread.id} />
      </div>
    </Step>
  )
}

export function IssueSteps(props: {
  asked: ReactNode
  threads: ReadonlyArray<Thread>
  working: boolean
}) {
  const result = useLatestResult(props.threads)
  const [viewer] = useState(createImageViewer)

  const written =
    result !== undefined && Predicate.isTagged(result.report, "Written")
      ? result.report.report
      : null

  return (
    <ol aria-label="Steps" className="flex flex-col gap-4 px-2">
      <Step label="You asked" look="done">
        {props.asked}
      </Step>
      {result === undefined ? (
        <Step label="Result" look="you">
          <p className="text-sm text-muted-foreground">
            {props.working ? "A Thread is still working on it." : "No Thread has reported yet."}
          </p>
        </Step>
      ) : (
        <>
          <Step label={`${result.thread.name} changed`} look="done">
            {Predicate.isTagged(result.report, "Written") && result.report.outdated && (
              <p className="text-xs text-pretty text-modified">
                Outdated: written before the branch's latest commits, so these checks may not cover
                them.
              </p>
            )}
            <p className="text-sm whitespace-pre-wrap text-pretty break-words">
              {written?.changed ?? "The agent changed files without writing a Report."}
            </p>
          </Step>
          {written !== null && written.checked.length > 0 && (
            <Step label="Checked" look="done">
              <CheckedList report={written} viewer={viewer} />
            </Step>
          )}
          {written !== null && (
            <Step
              label={written.unchecked.length === 0 ? "No gaps" : "Gap"}
              look={written.unchecked.length === 0 ? "done" : "gap"}
            >
              {written.unchecked.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  The agent flagged nothing it didn't check.
                </p>
              ) : (
                <>
                  <GapList report={written} />
                  <div>
                    <CoverTheGap thread={result.thread} report={written} />
                  </div>
                </>
              )}
            </Step>
          )}
          <Decide result={result} />
        </>
      )}
      <ImageViewer controller={viewer} />
    </ol>
  )
}

export function ResultRow(props: { result: ThreadResult; onOpen: () => void }) {
  const { thread, report } = props.result
  const verdict = verdictOf(report)

  const [, markLooked] = useLooked(thread.id, report)

  return (
    <div className="flex items-start gap-1">
      <Button
        variant="bare"
        className={cn(leadRow, "min-w-0 flex-1 items-start")}
        onClick={props.onOpen}
      >
        <verdict.icon
          aria-hidden
          className={cn("mt-0.5 size-3.5 shrink-0", verdict.warns ? "text-modified" : "text-added")}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{thread.name}</span>
          <span className="truncate text-xs text-muted-foreground">
            {verdict.text}
            {thread.issue !== null && ` · Issue ${thread.issue}`}
          </span>
        </span>
      </Button>
      <Button
        variant="ghost"
        size="xs"
        aria-label={`Looks good: ${thread.name}`}
        title="Looks good"
        onClick={markLooked}
      >
        <CircleCheck aria-hidden />
      </Button>
    </div>
  )
}
