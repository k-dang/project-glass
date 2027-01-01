import type { PullRequestWorkspace, SinceLooked } from "@glass/contracts"
import { cn } from "cn"
import { DateTime, Predicate } from "effect"
import { CircleAlert, History } from "lucide-react"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { useMinuteClock } from "./age"
import { LineCounts, lineCountsOf } from "./LineCounts"
import { FileMark } from "./FileMark"
import { type OwnComment, OwnComments } from "./OwnComments"
import { plural } from "./plural"
import type { SinceLook } from "./sinceLook"
import { lookedWhen } from "./sinceLooked"
import type { ReplyStore } from "./useReplies"
import type { Resolutions } from "./workspaceFeedback"

interface SinceLookedStripProps {
  state: SinceLooked
  look: SinceLook | null
  narrowed: boolean
  inChanges: boolean
  workspace: PullRequestWorkspace
  replies: ReplyStore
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

const noteOn = ({ baseMoved, unclear, rewritten }: SinceLook, baseBranch: string) => {
  const sentences = [
    baseMoved && `What came from ${baseBranch} is left out.`,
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
            replies={props.replies}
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

export function SinceLookedMark(props: { look: SinceLook; narrowed: boolean; path: string }) {
  const { look, narrowed, path } = props

  if (look.unclear.has(path))
    return (
      <FileMark icon={CircleAlert} className="text-modified">
        {narrowed ? "Full diff, can't compare" : "May have changed since you looked"}
      </FileMark>
    )

  if (look.noLongerChanged.has(path))
    return (
      <FileMark icon={History} className="text-muted-foreground">
        No longer in this PR
      </FileMark>
    )

  if (narrowed || !look.paths.has(path)) return null

  return (
    <FileMark icon={History} className="text-info">
      Changed since you looked
    </FileMark>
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
