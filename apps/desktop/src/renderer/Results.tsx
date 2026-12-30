import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  picturesOf,
  type Report as WrittenReport,
  type Thread,
  type ThreadReport,
} from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { CircleCheck, CircleDashed, CircleDot, Pin } from "lucide-react"
import { type ReactNode, useState } from "react"
import { Button } from "@/components/ui/button"
import { highlightCount, useHighlights } from "./HighlightsPane"
import { createImageViewer, ImageViewer, type ImageViewerController } from "./ImageViewer"
import { plural } from "./plural"
import { requestedPaneAtom } from "./sidePanelState"
import { Details, Pictures, threadReportAtom } from "./Report"

interface ThreadResult {
  readonly thread: Thread
  readonly report: ThreadReport
}

const writtenAt = ({ report }: ThreadResult) => report.report.writtenAt.epochMilliseconds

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

const newestFirst = (results: ReadonlyArray<ThreadResult>) =>
  results.toSorted((one, other) => writtenAt(other) - writtenAt(one))

const useLatestResult = (threads: ReadonlyArray<Thread>) => newestFirst(useResults(threads)).at(0)

function HighlightsLink(props: { threadId: string }) {
  const count = highlightCount(useHighlights(props.threadId))
  const navigate = useNavigate()
  const request = useAtomSet(requestedPaneAtom(props.threadId))

  if (count === 0) return null

  return (
    <Button
      variant="link"
      size="xs"
      className="self-start px-0"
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
    <ul aria-label="Checked" className="flex flex-col gap-3">
      {props.report.checked.map((claim, index) => (
        <li key={index} className="flex min-w-0 flex-col">
          <span className="text-pretty break-words">{claim.claim}</span>
          <span className="text-xs text-pretty break-words text-muted-foreground">{claim.how}</span>
          {picturesOf(claim).length > 0 && (
            <div className="mt-1.5">
              <Pictures claim={claim} viewer={props.viewer} small />
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

function GapList(props: { report: WrittenReport }) {
  return (
    <ul aria-label="Not checked" className="flex flex-col gap-3">
      {props.report.unchecked.map(({ claim, why }, index) => (
        <li key={index} className="flex min-w-0 flex-col">
          <span className="text-pretty break-words">{claim}</span>
          <span className="text-xs text-pretty break-words text-muted-foreground">{why}</span>
        </li>
      ))}
    </ul>
  )
}

function Step(props: { label: string; look: "done" | "gap" | "pending"; children: ReactNode }) {
  const Icon = { done: CircleCheck, gap: CircleDashed, pending: CircleDot }[props.look]
  const tone = { done: "text-added", gap: "text-modified", pending: "text-info" }[props.look]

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

function ResultSteps(props: { result: ThreadResult }) {
  const {
    thread,
    report: { report, outdated },
  } = props.result

  const [viewer] = useState(createImageViewer)

  return (
    <>
      <Step label={`${thread.name} changed`} look="done">
        {outdated && (
          <p className="text-xs text-pretty text-modified">
            Outdated: written before the branch's latest commits, so these checks may not cover
            them.
          </p>
        )}
        <p className="text-sm whitespace-pre-wrap text-pretty break-words">{report.changed}</p>
        <Details report={report} />
        <HighlightsLink threadId={thread.id} />
      </Step>
      {report.checked.length > 0 && (
        <Step label="Checked" look="done">
          <CheckedList report={report} viewer={viewer} />
        </Step>
      )}
      <Step
        label={report.unchecked.length === 0 ? "No gaps" : "Gap"}
        look={report.unchecked.length === 0 ? "done" : "gap"}
      >
        {report.unchecked.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            The agent flagged nothing it didn't check.
          </p>
        ) : (
          <GapList report={report} />
        )}
      </Step>
      <ImageViewer controller={viewer} />
    </>
  )
}

export function IssueSteps(props: {
  asked: ReactNode
  threads: ReadonlyArray<Thread>
  working: boolean
}) {
  const result = useLatestResult(props.threads)

  return (
    <ol aria-label="Steps" className="flex flex-col gap-4 px-2">
      <Step label="You asked" look="done">
        {props.asked}
      </Step>
      {result === undefined ? (
        <Step label="Result" look="pending">
          <p className="text-sm text-muted-foreground">
            {props.working ? "A Thread is still working on it." : "No Thread has reported yet."}
          </p>
        </Step>
      ) : (
        <ResultSteps result={result} />
      )}
    </ol>
  )
}
