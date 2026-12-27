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
import { useHoldScrollPosition } from "@/components/message-scroller"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Age } from "./age"
import { Backend, backendRuntime, watchBackend } from "./backend"
import { createImageViewer, ImageViewer, type ImageViewerController } from "./ImageViewer"
import { imageSrc } from "./pastedImages"
import { ShortSha } from "./shortSha"

export const threadReportAtom = Atom.family((threadId: string) =>
  watchBackend((backend) => backend.WatchThreadReport({ threadId })),
)

const pictureAtom = Atom.family((id: string) =>
  backendRuntime.atom(Backend.use((backend) => backend.ReadReportPicture({ id }))),
)

const SIDES = { before: "Before", after: "After" } as const

export const hasGaps = ({ missing, unchecked }: WrittenReport) =>
  missing !== undefined || unchecked.length > 0

export const verdictOf = (report: ThreadReport) =>
  Match.valueTags(report, {
    NoReport: () => ({ text: "No Report", warns: true, icon: FileQuestion }),
    Written: ({ report: written }) =>
      hasGaps(written)
        ? {
            text: [
              ...(written.missing === undefined ? [] : ["Part missing"]),
              ...(written.unchecked.length === 0
                ? []
                : [`${written.unchecked.length} not checked`]),
            ].join(" · "),
            warns: true,
            icon: CircleDashed,
          }
        : { text: "No gaps flagged", warns: false, icon: CircleCheck },
  })

export function Details(props: { report: WrittenReport }) {
  const { details = [] } = props.report

  return (
    details.length > 0 && (
      <ul aria-label="Details" className="flex list-disc flex-col gap-1 pl-5 text-sm">
        {details.map((detail, index) => (
          <li key={index} className="text-pretty break-words">
            {detail}
          </li>
        ))}
      </ul>
    )
  )
}

export function Missing(props: { report: WrittenReport }) {
  const { missing } = props.report

  return (
    missing !== undefined && (
      <p className="text-sm text-pretty break-words">
        <span className="font-medium text-modified">Missing:</span> {missing}
      </p>
    )
  )
}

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
  const holdScrollPosition = useHoldScrollPosition()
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
        <Collapsible onOpenChange={holdScrollPosition}>
          <CollapsibleTrigger className="group/trigger flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <ChevronRight
              aria-hidden
              className="size-3.5 transition-transform duration-150 ease-out group-data-open/trigger:rotate-90 motion-reduce:transition-none"
            />
            What the agent checked ({checked.length})
          </CollapsibleTrigger>
          <CollapsibleContent className="h-auto [interpolate-size:allow-keywords] overflow-hidden transition-[height,opacity] duration-150 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 motion-safe:data-starting-style:h-0 motion-safe:data-ending-style:h-0">
            <ul aria-label="Checked" className="flex flex-col gap-2 pt-2 pl-5.5">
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

function Verdict(props: { report: ThreadReport; children?: ReactNode }) {
  const verdict = verdictOf(props.report)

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

export function ReportSummary(props: { report: ThreadReport }) {
  const { report } = props

  return (
    <section aria-label="Report" className="flex flex-col gap-3 text-sm">
      {Predicate.isTagged(report, "Written") ? (
        <>
          {report.outdated && (
            <p className="text-xs text-pretty text-modified">
              Outdated: written before the branch's latest commits.
            </p>
          )}
          <p className="whitespace-pre-wrap text-pretty break-words">{report.report.changed}</p>
          <Details report={report.report} />
          <Missing report={report.report} />
          <Verdict report={report}>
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

const useThreadReport = (threadId: string) =>
  Option.getOrNull(AsyncResult.value(useAtomValue(threadReportAtom(threadId))))

export function ThreadReportChip(props: { threadId: string }) {
  const report = useThreadReport(props.threadId)

  if (report === null) return null

  const verdict = verdictOf(report)
  const written = Predicate.isTagged(report, "Written")
  const label = written && report.outdated ? `${verdict.text} · Outdated` : verdict.text

  return (
    <Popover>
      <PopoverTrigger
        aria-label={written ? `Report: ${label}` : label}
        className={cn(
          "flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs hover:bg-muted/60 @max-sm/title:px-1.5 @max-sm/title:py-1",
          verdict.warns || (written && report.outdated)
            ? "text-modified"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <verdict.icon aria-hidden className="size-3.5" />
        <span className="whitespace-nowrap @max-sm/title:hidden">{label}</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-[70vh] w-xl max-w-[calc(100vw-2rem)] overflow-y-auto p-4"
      >
        <ReportSummary report={report} />
      </PopoverContent>
    </Popover>
  )
}
