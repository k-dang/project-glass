import { useAtomValue } from "@effect/atom-react"
import {
  type CheckedClaim,
  picturesOf,
  type Report as WrittenReport,
  type ThreadReport,
} from "@glass/contracts"
import { DialogTrigger } from "@ui-sdk/react/dialog"
import { cn } from "cn"
import { Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { ChevronRight, CircleCheck, CircleDashed, FileQuestion } from "lucide-react"
import { type ReactNode, useState } from "react"
import { Link } from "@tanstack/react-router"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Age } from "./age"
import { Backend, backendRuntime, watchBackend } from "./backend"
import { createImageViewer, ImageViewer, type ImageViewerController } from "./ImageViewer"
import { imageSrc } from "./pastedImages"
import { plural } from "./plural"
import { ShortSha } from "./shortSha"
import { threadColumn } from "./threadColumn"

export const threadReportAtom = Atom.family((threadId: string) =>
  watchBackend((backend) => backend.WatchThreadReport({ threadId })),
)

const pictureAtom = Atom.family((id: string) =>
  backendRuntime.atom(Backend.use((backend) => backend.ReadReportPicture({ id }))),
)

const SIDES = { before: "Before", after: "After" } as const

export const verdictOf = (report: ThreadReport, head?: string) =>
  Match.valueTags(report, {
    NoReport: () => ({ text: "No Report", warns: true, icon: FileQuestion }),
    Written: ({ report: { unchecked, commit } }) =>
      head !== undefined && commit !== head
        ? { text: "Report is for another commit", warns: true, icon: CircleDashed }
        : unchecked.length === 0
          ? { text: "No gaps flagged", warns: false, icon: CircleCheck }
          : {
              text: `${plural(unchecked.length, "thing")} not checked`,
              warns: true,
              icon: CircleDashed,
            },
  })

function Picture(props: {
  id: string
  label: string
  viewer: ImageViewerController
  small?: boolean | undefined
}) {
  const picture = useAtomValue(pictureAtom(props.id))

  const src = Option.match(AsyncResult.value(picture), {
    onNone: () => null,
    onSome: ({ mediaType, data }) => imageSrc(mediaType, data),
  })

  return (
    <figure className="flex flex-col gap-1">
      {src === null ? (
        <span
          className={cn(
            "block rounded-md border bg-muted",
            props.small ? "h-20 w-32" : "h-28 w-44",
          )}
        />
      ) : (
        <DialogTrigger
          controller={props.viewer}
          payload={{ images: [{ src, name: props.label }], index: 0 }}
          aria-label={`Open the ${props.label.toLowerCase()} picture`}
          className="cursor-zoom-in rounded-md"
        >
          <img
            src={src}
            alt=""
            decoding="async"
            className={cn(
              "rounded-md border object-cover object-top",
              props.small ? "h-20 w-32" : "h-28 w-44",
            )}
          />
        </DialogTrigger>
      )}
      <figcaption className="text-xs text-muted-foreground">{props.label}</figcaption>
    </figure>
  )
}

export function Pictures(props: {
  claim: CheckedClaim
  viewer: ImageViewerController
  small?: boolean | undefined
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {picturesOf(props.claim).map(({ side, id }, index) => (
        <div key={id} className="flex items-center gap-3">
          {index > 0 && <ChevronRight aria-hidden className="size-4 text-muted-foreground" />}
          <Picture id={id} label={SIDES[side]} viewer={props.viewer} small={props.small} />
        </div>
      ))}
    </div>
  )
}

function Claims(props: { report: WrittenReport }) {
  const { checked, unchecked } = props.report
  const [viewer] = useState(createImageViewer)
  const pictured = checked.filter((claim) => picturesOf(claim).length > 0)

  return (
    <>
      {unchecked.length > 0 && (
        <ul aria-label="Not checked" className="flex flex-col gap-1.5 pl-5.5">
          {unchecked.map(({ claim, why }, index) => (
            <li key={index} className="flex flex-col">
              <span className="text-pretty break-words">{claim}</span>
              <span className="text-xs text-pretty break-words text-muted-foreground">{why}</span>
            </li>
          ))}
        </ul>
      )}
      {pictured.map((claim, index) => (
        <figure key={index} className="flex flex-col gap-1.5 pl-5.5">
          <figcaption className="text-xs text-pretty break-words text-muted-foreground">
            {claim.claim}
          </figcaption>
          <Pictures claim={claim} viewer={viewer} />
        </figure>
      ))}
      {checked.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="group/trigger flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <ChevronRight
              aria-hidden
              className="size-3.5 transition-transform duration-200 ease-out group-data-open/trigger:rotate-90 motion-reduce:transition-none"
            />
            What the agent checked ({checked.length})
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2 pl-5.5">
            <ul aria-label="Checked" className="flex flex-col gap-2">
              {checked.map(({ claim, how }, index) => (
                <li key={index} className="flex gap-2">
                  <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-added" />
                  <div className="flex flex-col">
                    <span className="text-pretty break-words">{claim}</span>
                    <span className="text-xs text-pretty break-words text-muted-foreground">
                      {how}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
      <ImageViewer controller={viewer} />
    </>
  )
}

function Verdict(props: { report: ThreadReport; head?: string | undefined; children?: ReactNode }) {
  const verdict = verdictOf(props.report, props.head)

  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <h3
        className={cn(
          "flex items-center gap-1.5 font-medium",
          verdict.warns ? "text-modified" : "text-added",
        )}
      >
        <verdict.icon aria-hidden className="size-4 shrink-0" />
        {verdict.text}
      </h3>
      {props.children}
    </div>
  )
}

export function ReportSummary(props: { report: ThreadReport; head?: string | undefined }) {
  const { report, head } = props

  return (
    <section aria-label="Report" className="flex flex-col gap-3 text-sm">
      {Predicate.isTagged(report, "Written") ? (
        <>
          {head === undefined
            ? report.outdated && (
                <p className="text-xs text-pretty text-modified">
                  Outdated: written before the branch's latest commits.
                </p>
              )
            : report.report.commit !== head && (
                <p className="text-xs text-pretty text-modified">
                  Written at <ShortSha sha={report.report.commit} />, not at the PR's head{" "}
                  <ShortSha sha={head} />.
                </p>
              )}
          <p className="whitespace-pre-wrap text-pretty break-words">{report.report.changed}</p>
          <Verdict report={report} head={head}>
            <span className="text-xs text-muted-foreground">
              Report at <ShortSha sha={report.report.commit} /> ·{" "}
              <Age at={report.report.writtenAt} className="" />
            </span>
          </Verdict>
          <Claims report={report.report} />
        </>
      ) : (
        <>
          <Verdict report={report} />
          <p className="text-pretty text-muted-foreground">
            The agent changed files without writing one.
          </p>
        </>
      )}
    </section>
  )
}

export const useThreadReport = (threadId: string) =>
  Option.getOrNull(AsyncResult.value(useAtomValue(threadReportAtom(threadId))))

export function ThreadReportCard(props: { threadId: string }) {
  const report = useThreadReport(props.threadId)

  return (
    report !== null && (
      <div className="rounded-lg border bg-card px-4 py-3">
        <ReportSummary report={report} />
      </div>
    )
  )
}

export function ThreadReportChip(props: { threadId: string }) {
  const report = useThreadReport(props.threadId)
  const [column, setColumn] = useState<HTMLDivElement | null>(null)

  if (report === null) return null

  const verdict = verdictOf(report)

  return (
    <div className="pb-1.5">
      <div ref={setColumn} className={cn(threadColumn, "flex justify-end")}>
        <Popover>
          <PopoverTrigger className="flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground">
            <verdict.icon aria-hidden className="size-3.5" />
            {Predicate.isTagged(report, "Written")
              ? `Report · ${verdict.text}${report.outdated ? " · Outdated" : ""}`
              : verdict.text}
          </PopoverTrigger>
          <PopoverContent
            side="top"
            anchor={column}
            className="max-h-[70vh] w-(--anchor-width) overflow-y-auto p-4"
          >
            <ReportSummary report={report} />
          </PopoverContent>
        </Popover>
      </div>
    </div>
  )
}

export function PullRequestReportChip(props: { threadId: string; head: string }) {
  const report = useThreadReport(props.threadId)

  if (report === null) return null

  const verdict = verdictOf(report, props.head)

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            size="xs"
            className="h-6 gap-1 rounded-full px-2 text-xs font-normal text-foreground"
          />
        }
      >
        <verdict.icon
          aria-hidden
          className={cn("size-3.5", verdict.warns ? "text-modified" : "text-added")}
        />
        {Predicate.isTagged(report, "Written") && report.report.commit === props.head
          ? `Report · ${verdict.text}`
          : verdict.text}
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-96 gap-3 overflow-y-auto p-4">
        <ReportSummary report={report} head={props.head} />
        <Link
          to="/threads/$threadId"
          params={{ threadId: props.threadId }}
          className="text-xs text-info hover:underline"
        >
          Open the Thread that wrote it
        </Link>
      </PopoverContent>
    </Popover>
  )
}
