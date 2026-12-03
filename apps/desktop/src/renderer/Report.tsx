import { useAtomValue } from "@effect/atom-react"
import {
  type CheckedClaim,
  picturesOf,
  type PullRequestRef,
  type Report as WrittenReport,
  referenceKey,
  shortSha,
  type ThreadReport,
} from "@glass/contracts"
import { DialogTrigger } from "@ui-sdk/react/dialog"
import { cn } from "cn"
import { Match, Option, Predicate, Stream } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { ChevronRight } from "lucide-react"
import { type ReactNode, useId, useState } from "react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Age } from "./age"
import { Backend, backendRuntime } from "./backend"
import { createImageViewer, ImageViewer, type ImageViewerController } from "./ImageViewer"
import { imageSrc } from "./pastedImages"
import { ShortSha } from "./shortSha"
import { threadPullRequestsAtom } from "./threadsArea"
import { warningTone } from "./status"

const threadReportAtom = Atom.family((threadId: string) =>
  backendRuntime.atom(
    Stream.unwrap(Backend.useSync((backend) => backend.WatchThreadReport({ threadId }))),
  ),
)

const pictureAtom = Atom.family((id: string) =>
  backendRuntime.atom(Backend.use((backend) => backend.ReadReportPicture({ id }))),
)

const NO_REPORT = "No Report. The agent changed files without writing one."

const SIDES = { before: "Before", after: "After" } as const

function Picture(props: { id: string; label: string; viewer: ImageViewerController }) {
  const picture = useAtomValue(pictureAtom(props.id))

  const src = Option.match(AsyncResult.value(picture), {
    onNone: () => null,
    onSome: ({ mediaType, data }) => imageSrc(mediaType, data),
  })

  return (
    <figure className="flex flex-col gap-1">
      {src === null ? (
        <span className="block h-20 w-32 rounded-md border bg-muted" />
      ) : (
        <DialogTrigger
          controller={props.viewer}
          payload={{ images: [{ src, name: props.label }], index: 0 }}
          aria-label={`Open the ${props.label.toLowerCase()} picture`}
          className="rounded-md"
        >
          <img
            src={src}
            alt=""
            decoding="async"
            className="h-20 w-32 rounded-md border object-cover object-top"
          />
        </DialogTrigger>
      )}
      <figcaption className="text-xs text-muted-foreground">{props.label}</figcaption>
    </figure>
  )
}

function Checked(props: { claim: CheckedClaim; viewer: ImageViewerController }) {
  const pictures = picturesOf(props.claim)

  return (
    <li className="flex flex-col gap-1.5">
      <p className="text-pretty break-words">{props.claim.claim}</p>
      <p className="text-pretty break-words text-muted-foreground">{props.claim.how}</p>
      {pictures.length > 0 && (
        <div className="flex flex-wrap gap-3">
          {pictures.map(({ side, id }) => (
            <Picture key={id} id={id} label={SIDES[side]} viewer={props.viewer} />
          ))}
        </div>
      )}
    </li>
  )
}

function Section(props: { title: string; children: ReactNode; className?: string }) {
  const id = useId()

  return (
    <section aria-labelledby={id} className={cn("flex flex-col gap-1.5", props.className)}>
      <h4 id={id} className="text-xs font-medium text-muted-foreground">
        {props.title}
      </h4>
      {props.children}
    </section>
  )
}

function Written(props: { report: WrittenReport; outdated: boolean }) {
  const { changed, checked, unchecked, commit, writtenAt } = props.report
  const [viewer] = useState(createImageViewer)

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Written at <ShortSha sha={commit} /> · <Age at={writtenAt} className="" />
      </p>
      {props.outdated && (
        <p className={cn("text-pretty", warningTone)}>
          Outdated: written before the branch's latest commits.
        </p>
      )}
      <Section title="Not checked" className="rounded-md border border-amber-500/40 px-3 py-2">
        {unchecked.length === 0 ? (
          <p className="text-muted-foreground">Nothing. The agent says it checked everything.</p>
        ) : (
          <ul className="flex list-disc flex-col gap-1 pl-4">
            {unchecked.map(({ claim, why }, index) => (
              <li key={index} className="text-pretty break-words">
                {claim} <span className="text-muted-foreground">{why}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="What changed">
        <p className="whitespace-pre-wrap text-pretty break-words">{changed}</p>
      </Section>
      <Section title="Checked">
        {checked.length === 0 ? (
          <p className="text-muted-foreground">Nothing.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {checked.map((claim, index) => (
              <Checked key={index} claim={claim} viewer={viewer} />
            ))}
          </ul>
        )}
      </Section>
      <ImageViewer controller={viewer} />
    </>
  )
}

export function ReportCard(props: { report: ThreadReport }) {
  const headingId = useId()

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border bg-card px-4 py-3 text-sm"
    >
      <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
        Report
      </h3>
      {Predicate.isTagged(props.report, "Written") ? (
        <Written report={props.report.report} outdated={props.report.outdated} />
      ) : (
        <p className={cn("text-pretty", warningTone)}>{NO_REPORT}</p>
      )}
    </section>
  )
}

const useThreadReport = (threadId: string) =>
  Option.getOrNull(AsyncResult.value(useAtomValue(threadReportAtom(threadId))))

export function ThreadReportCard(props: { threadId: string }) {
  const report = useThreadReport(props.threadId)

  return report === null ? null : <ReportCard report={report} />
}

export function PullRequestReportCard(props: { pullRequest: PullRequestRef }) {
  const key = referenceKey(props.pullRequest)

  const opened = Option.getOrUndefined(AsyncResult.value(useAtomValue(threadPullRequestsAtom)))

  const threadId =
    opened === undefined
      ? undefined
      : [...opened.values()].find(({ ref }) => referenceKey(ref) === key)?.threadId

  return threadId === undefined ? null : <ThreadReportCard threadId={threadId} />
}

export function ThreadReportBar(props: { threadId: string }) {
  const report = useThreadReport(props.threadId)

  if (report === null) return null

  const { summary, warns } = Match.valueTags(report, {
    NoReport: () => ({ summary: NO_REPORT, warns: true }),
    Written: ({ report: { commit, unchecked }, outdated }) => ({
      summary: `Report at ${shortSha(commit)} · Not checked: ${unchecked.length === 0 ? "nothing" : unchecked.length}${outdated ? " · Outdated" : ""}`,
      warns: outdated,
    }),
  })

  return (
    <Collapsible className="w-full px-6 pb-2">
      <CollapsibleTrigger
        className={cn(
          "group/trigger flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs hover:bg-muted/50",
          warns ? warningTone : "text-muted-foreground",
        )}
      >
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-200 ease-out group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
        />
        <span className="min-w-0 truncate">{summary}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 max-h-[50vh] overflow-y-auto">
        <ReportCard report={report} />
      </CollapsibleContent>
    </Collapsible>
  )
}
