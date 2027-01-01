import { useAtomValue } from "@effect/atom-react"
import type {
  LineReviewThread,
  OutdatedReviewThread,
  PullRequestWorkspace,
  SinceLooked,
} from "@glass/contracts"
import { cn } from "cn"
import { DateTime, Predicate } from "effect"
import { Atom } from "effect/reactivity"
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  History,
  MessageSquare,
  PenLine,
  Reply,
} from "lucide-react"
import { type ReactNode, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { useMinuteClock } from "./age"
import { LineCounts, lineCountsOf } from "./LineCounts"
import { plural } from "./plural"
import { lookedWhen, type SinceLook } from "./sinceLooked"
import type { Resolutions } from "./workspaceFeedback"

interface SinceLookedStripProps {
  state: SinceLooked
  look: SinceLook | null
  narrowed: boolean
  inChanges: boolean
  workspace: PullRequestWorkspace
  resolutions: Resolutions
  onNarrow: (narrowed: boolean) => void
  onShowComment: (comment: OwnComment) => void
  onRetry: () => void
}

export function SinceLookedStrip(props: SinceLookedStripProps) {
  const { state, look } = props
  const now = useMinuteClock()

  if (!("lookedAt" in state)) return null

  const when = lookedWhen(DateTime.toDateUtc(state.lookedAt), now)

  if (Predicate.isTagged(state, "Comparing"))
    return <Strip>Working out what changed since you looked {when}…</Strip>

  if (look === null)
    return (
      <Strip
        action={
          <Button variant="outline" size="sm" onClick={props.onRetry}>
            Try again
          </Button>
        }
      >
        Couldn't work out what changed since you looked {when}. This is the full diff.
      </Strip>
    )

  return <ComparedStrip {...props} look={look} when={when} />
}

function Strip(props: {
  children: ReactNode
  narrowed?: boolean
  details?: ReactNode
  action?: ReactNode
  note?: string | null
}) {
  return (
    <section
      aria-label="Since you last looked"
      className={cn(
        "flex shrink-0 flex-col gap-1 border-b px-6 py-1.5 text-sm",
        props.narrowed ? "bg-info/10" : "bg-muted/40",
      )}
    >
      <div className="flex min-h-7 items-center gap-2">
        <History aria-hidden className="size-4 shrink-0 text-info" />
        <span className="min-w-0 truncate">{props.children}</span>
        {props.details}
        {props.action !== undefined && <span className="ml-auto flex">{props.action}</span>}
      </div>
      {props.note != null && (
        <p className="pb-1 pl-6 text-xs leading-5 text-pretty text-muted-foreground">
          {props.note}
        </p>
      )}
    </section>
  )
}

const noteOn = ({ compared, unclear, rewritten }: SinceLook, baseBranch: string) => {
  const sentences = [
    compared.baseMoved && `What came from ${baseBranch} is left out.`,
    unclear.size > 0 &&
      `${plural(unclear.size, "file")} had conflicts with ${baseBranch}, so Glass can't tell this PR's edits from ${baseBranch}'s there. ${unclear.size === 1 ? "It shows its" : "They show their"} full diff.`,
    rewritten &&
      "At least as many lines changed since as the whole PR has, so the full diff is the easier read.",
  ].filter(Predicate.isString)

  return sentences.length === 0 ? null : sentences.join(" ")
}

function Headline(props: { look: SinceLook; narrowed: boolean; fileCount: number; when: string }) {
  const { look, when } = props
  const { files, noLongerChanged, rewritten } = look

  if (files.length === 0)
    return (
      <>
        <strong className="font-medium">Nothing in this PR changed</strong> since you looked {when}
      </>
    )

  if (props.narrowed)
    return (
      <>
        <strong className="font-medium">Showing only what changed</strong> since you looked {when} ·{" "}
        {files.length - noLongerChanged.size} of {plural(props.fileCount, "file")}
        {noLongerChanged.size > 0 && `, and ${noLongerChanged.size} no longer in this PR`}
      </>
    )

  return (
    <>
      <strong className="font-medium">
        {rewritten ? "Mostly rewritten" : `${plural(files.length, "file")} changed`}
      </strong>{" "}
      since you looked {when}
    </>
  )
}

function ComparedStrip(
  props: Omit<SinceLookedStripProps, "state" | "look" | "onRetry"> & {
    look: SinceLook
    when: string
  },
) {
  const { look, workspace, inChanges } = props
  const narrowed = props.narrowed && inChanges

  return (
    <Strip
      narrowed={narrowed}
      note={noteOn(look, workspace.pullRequest.baseBranch)}
      details={
        <>
          <LineCounts {...lineCountsOf(look.files)} />
          <OwnComments
            workspace={workspace}
            resolutions={props.resolutions}
            onShow={props.onShowComment}
          />
        </>
      }
      action={
        look.files.length > 0 && (
          <Button variant="outline" size="sm" onClick={() => props.onNarrow(!narrowed)}>
            {!inChanges
              ? "Read what changed"
              : narrowed
                ? "Show full diff"
                : "Show only what changed"}
          </Button>
        )
      }
    >
      <Headline
        look={look}
        narrowed={narrowed}
        fileCount={workspace.files.length}
        when={props.when}
      />
    </Strip>
  )
}

export type OwnComment = LineReviewThread | OutdatedReviewThread

const standings = {
  unanswered: { icon: CircleAlert, tone: "text-modified", label: "No response" },
  replied: { icon: Reply, tone: "text-info", label: "Replied, same code" },
  codeChanged: { icon: PenLine, tone: "text-added", label: "Code changed" },
  resolved: { icon: CircleCheck, tone: "text-viewed", label: "Resolved" },
}

const byUrgency: ReadonlyArray<keyof typeof standings> = [
  "unanswered",
  "replied",
  "codeChanged",
  "resolved",
]

const useOwnComments = (workspace: PullRequestWorkspace, resolutions: Resolutions) => {
  const atom = useMemo(
    () =>
      Atom.make((get) => {
        const { viewer, lineReviewThreads, outdatedReviewThreads } = workspace
        const outdated = new Set<OwnComment>(outdatedReviewThreads)

        const standingOf = (comment: OwnComment): keyof typeof standings => {
          if (get(resolutions.viewAtom(comment.id)).confirmed ?? comment.resolved) return "resolved"

          if (outdated.has(comment)) return "codeChanged"

          return comment.comments.at(-1)?.author === viewer.login ? "unanswered" : "replied"
        }

        return [...lineReviewThreads, ...outdatedReviewThreads]
          .flatMap((comment) =>
            comment.comments[0].author === viewer.login
              ? [{ comment, standing: standingOf(comment) }]
              : [],
          )
          .toSorted((a, b) => byUrgency.indexOf(a.standing) - byUrgency.indexOf(b.standing))
      }),
    [workspace, resolutions],
  )

  return useAtomValue(atom)
}

function OwnComments(props: {
  workspace: PullRequestWorkspace
  resolutions: Resolutions
  onShow: (comment: OwnComment) => void
}) {
  const own = useOwnComments(props.workspace, props.resolutions)
  const [open, setOpen] = useState(false)

  if (own.length === 0) return null

  const unanswered = own.filter(({ standing }) => standing === "unanswered").length

  const summary =
    unanswered === 0
      ? `${plural(own.length, "comment")} answered`
      : `${unanswered} of ${plural(own.length, "comment")} unanswered`

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="xs"
            className="font-normal"
            aria-label={`Your comments: ${summary}`}
          />
        }
      >
        <MessageSquare aria-hidden className={unanswered > 0 ? "text-modified" : undefined} />
        {summary}
        <ChevronDown aria-hidden className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-112 gap-1 p-1.5">
        <PopoverTitle className="px-2 pt-1 text-xs text-muted-foreground">
          Your comments
        </PopoverTitle>
        <ul className="flex max-h-96 flex-col overflow-y-auto">
          {own.map(({ comment, standing }) => {
            const { icon: Icon, tone, label } = standings[standing]

            return (
              <li key={comment.id}>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setOpen(false)
                    props.onShow(comment)
                  }}
                  className="h-auto w-full items-start justify-start gap-2.5 px-2 py-2 text-left font-normal whitespace-normal"
                >
                  <Icon aria-hidden className={cn("mt-0.5", tone)} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="line-clamp-2">{comment.comments[0].body}</span>
                    <span className="flex min-w-0 gap-1.5 text-xs text-muted-foreground">
                      <span className={cn("shrink-0", tone)}>{label}</span>
                      <span className="truncate font-mono">{comment.path}</span>
                    </span>
                  </span>
                </Button>
              </li>
            )
          })}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

export function SinceLookedMark(props: { look: SinceLook; narrowed: boolean; path: string }) {
  const { look, narrowed, path } = props

  if (look.unclear.has(path))
    return (
      <Mark icon={CircleAlert} tone="text-modified">
        {narrowed ? "Full diff, can't compare" : "May have changed since you looked"}
      </Mark>
    )

  if (look.noLongerChanged.has(path))
    return (
      <Mark icon={History} tone="text-muted-foreground">
        No longer in this PR
      </Mark>
    )

  if (narrowed || look.layout.diffOf(path) === null) return null

  return (
    <Mark icon={History} tone="text-info">
      Changed since you looked
    </Mark>
  )
}

function Mark(props: { icon: typeof History; tone: string; children: string }) {
  const Icon = props.icon

  return (
    <span className={cn("flex items-center gap-1 status-label", props.tone)} title={props.children}>
      <Icon aria-hidden className="size-3" />
      <span className="@max-lg/diff:sr-only">{props.children}</span>
    </span>
  )
}

export function UnchangedFiles(props: {
  look: SinceLook
  viewed: ReadonlySet<string>
  onShowFull: () => void
}) {
  const { unchanged } = props.look
  const unread = unchanged.filter((path) => !props.viewed.has(path)).length

  if (unchanged.length === 0) return null

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={props.onShowFull}
      title="Show full diff"
      className="mx-3 mb-2 shrink-0 justify-start px-2 font-normal text-muted-foreground"
    >
      {plural(unchanged.length, "file")} unchanged
      {unread > 0 && <span className="text-modified">· {unread} not viewed yet</span>}
    </Button>
  )
}
