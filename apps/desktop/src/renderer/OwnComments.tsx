import { useAtomValue } from "@effect/atom-react"
import type { LineReviewThread, OutdatedReviewThread, PullRequestWorkspace } from "@glass/contracts"
import { cn } from "cn"
import { Atom } from "effect/reactivity"
import { ChevronDown, CircleAlert, CircleCheck, MessageSquare, PenLine, Reply } from "lucide-react"
import { useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { preview } from "./Notes"
import { plural } from "./plural"
import type { ReplyStore } from "./useReplies"
import type { Resolutions } from "./workspaceFeedback"

export type OwnComment = LineReviewThread | OutdatedReviewThread

const standings = {
  unanswered: { icon: CircleAlert, tone: "text-modified", label: "No response" },
  replied: { icon: Reply, tone: "text-info", label: "Replied, same code" },
  codeChanged: { icon: PenLine, tone: "text-added", label: "Code changed" },
  resolved: { icon: CircleCheck, tone: "text-viewed", label: "Resolved" },
}

const byUrgency = Object.keys(standings)

const useOwnComments = (
  workspace: PullRequestWorkspace,
  replies: ReplyStore,
  resolutions: Resolutions,
) => {
  const atom = useMemo(
    () =>
      Atom.make((get) => {
        const { viewer, lineReviewThreads, outdatedReviewThreads } = workspace

        const standingOf = (comment: OwnComment): keyof typeof standings => {
          if (get(resolutions.viewAtom(comment.id)).confirmed ?? comment.resolved) return "resolved"

          if ("codeChanged" in comment && comment.codeChanged) return "codeChanged"

          const sent = get(replies.viewsAtom).get(comment.id)?.published.at(-1)
          const last = sent ?? comment.comments.at(-1)

          return last?.author === viewer.login ? "unanswered" : "replied"
        }

        return [...lineReviewThreads, ...outdatedReviewThreads]
          .flatMap((comment) =>
            comment.comments[0].author === viewer.login
              ? [{ comment, standing: standingOf(comment) }]
              : [],
          )
          .toSorted((a, b) => byUrgency.indexOf(a.standing) - byUrgency.indexOf(b.standing))
      }),
    [workspace, replies, resolutions],
  )

  return useAtomValue(atom)
}

export function OwnComments(props: {
  workspace: PullRequestWorkspace
  replies: ReplyStore
  resolutions: Resolutions
  onShow: (comment: OwnComment) => void
}) {
  const own = useOwnComments(props.workspace, props.replies, props.resolutions)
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
                    <span className="line-clamp-2">{preview(comment)}</span>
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
