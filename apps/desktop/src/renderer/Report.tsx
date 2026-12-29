import { useAtomValue } from "@effect/atom-react"
import {
  type CheckedClaim,
  picturesOf,
  type Report as WrittenReport,
  type ThreadReport,
} from "@glass/contracts"
import { DialogTrigger } from "@ui-sdk/react/dialog"
import { cn } from "cn"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { ChevronRight, CircleCheck, CircleDashed } from "lucide-react"
import { useState } from "react"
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

export const verdictOf = ({ report: { unchecked } }: ThreadReport) =>
  unchecked.length === 0
    ? { text: "No gaps flagged", warns: false, icon: CircleCheck }
    : { text: `${unchecked.length} not checked`, warns: true, icon: CircleDashed }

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

export function ReportSummary(props: { report: ThreadReport }) {
  const { report, outdated } = props.report
  const verdict = verdictOf(props.report)

  return (
    <section aria-label="Report" className="flex flex-col gap-3 text-sm">
      {outdated && (
        <p className="text-xs text-pretty text-modified">
          Outdated: written before the branch's latest commits.
        </p>
      )}
      <p className="whitespace-pre-wrap text-pretty break-words">{report.changed}</p>
      <Details report={report} />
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
        <span className="text-xs text-muted-foreground">
          Report at <ShortSha sha={report.commit} /> · <Age at={report.writtenAt} className="" />
        </span>
      </div>
      <Claims report={report} />
    </section>
  )
}

const useThreadReport = (threadId: string) =>
  Option.getOrNull(AsyncResult.value(useAtomValue(threadReportAtom(threadId))))

export function ThreadReportChip(props: { threadId: string }) {
  const report = useThreadReport(props.threadId)

  if (report === null) return null

  const verdict = verdictOf(report)
  const label = report.outdated ? `${verdict.text} · Outdated` : verdict.text

  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Report: ${label}`}
        className={cn(
          "flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs hover:bg-muted/60 @max-sm/title:px-1.5 @max-sm/title:py-1",
          verdict.warns || report.outdated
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
