import { RegistryContext, useAtomMount, useAtomValue } from "@effect/atom-react"
import { type PullRequestRef, referenceKey, sameReference } from "@glass/contracts"
import { Link, useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ArrowRight, ListChecks, ListOrdered, ListPlus } from "lucide-react"
import { type ReactNode, useContext, useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useActions } from "./actions"
import { removeFromReviewQueue, reviewedOutAtom, savedReviewQueueAtom } from "./reviewQueue"
import { ReviewQueueField } from "./ReviewQueueTab"
import { listSearchAtom, openWorkspaceAtom, preloadAtom, targetAtom } from "./reviewsArea"
import { agentReviewStates } from "./useAgentReview"
import { tourStates } from "./useTour"

export function ReviewQueueBar(props: {
  current: PullRequestRef
  onOpen: (pullRequest: PullRequestRef) => void
}) {
  const registry = useContext(RegistryContext)
  const navigate = useNavigate()
  const entries = Option.getOrElse(AsyncResult.value(useAtomValue(savedReviewQueueAtom)), () => [])
  const reviewedOut = useAtomValue(reviewedOutAtom)
  const key = referenceKey(props.current)
  const position = entries.findIndex((queued) => referenceKey(queued.pullRequest.ref) === key)
  const queued = position !== -1

  const next =
    queued && entries.length > 1 ? (entries[(position + 1) % entries.length] ?? null) : null

  const reviewedOutHere = reviewedOut !== null && referenceKey(reviewedOut.ref) === key

  const after = reviewedOutHere ? (entries[reviewedOut.position % entries.length] ?? null) : null

  const upcoming = queued ? next : after

  const preload = AsyncResult.isSuccess(useAtomValue(openWorkspaceAtom)) && upcoming !== null && (
    <Preload pullRequest={upcoming.pullRequest.ref} />
  )

  const removeThenNext = async () => {
    const current = props.current

    if (next !== null) {
      await navigate({ to: "/reviews/$owner/$repo/$number", params: next.pullRequest.ref })

      const target = registry.get(targetAtom)
      const stayedToKeepUnsavedWork = target !== null && sameReference(target, current)

      if (stayedToKeepUnsavedWork) return
    }

    await removeFromReviewQueue(registry, current)
  }

  useActions([
    queued && {
      id: "remove-from-review-queue",
      title:
        next === null ? "Remove from Review queue" : "Remove from Review queue & open the next PR",
      group: "Pull request",
      icon: ListChecks,
      shortcut: { key: "]", mod: true },
      run: () => void removeThenNext(),
    },
    next !== null && {
      id: "next-queued",
      title: "Next queued PR",
      group: "Pull request",
      icon: ArrowRight,
      shortcut: { key: ["]", "}"], mod: true, shift: true },
      run: () => props.onOpen(next.pullRequest.ref),
    },
  ])

  if (queued) {
    return (
      <Strip>
        <ol
          aria-label="Review queue order"
          className="flex min-w-0 items-center gap-1 overflow-hidden p-1"
        >
          {entries.map((entry, index) => (
            <li key={entry.pullRequest.url}>
              <Button
                variant="bare"
                title={entry.pullRequest.title}
                aria-label={entry.pullRequest.title}
                aria-current={index === position || undefined}
                onClick={() => props.onOpen(entry.pullRequest.ref)}
                className={cn(
                  "block size-2.5 rounded-full",
                  entry.openedSinceQueued ? "bg-info" : "bg-muted-foreground/30",
                  index === position &&
                    "ring-2 ring-foreground ring-offset-1 ring-offset-background",
                )}
              />
            </li>
          ))}
        </ol>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {position + 1} of {entries.length}
        </span>
        {preload}
        <div className="ml-auto flex items-center gap-2">
          <AddToReviewQueue />
          <Button
            variant="ghost"
            size="sm"
            className="px-3 text-xs leading-4 text-muted-foreground"
            aria-keyshortcuts="Meta+] Control+]"
            onClick={() => void removeThenNext()}
          >
            {next === null ? "Remove from Review queue" : "Remove & next"}
          </Button>
          {next !== null && (
            <Button
              variant="outline"
              size="sm"
              className="px-3 text-xs leading-4"
              aria-keyshortcuts="Meta+Shift+] Control+Shift+]"
              onClick={() => props.onOpen(next.pullRequest.ref)}
            >
              Next PR
            </Button>
          )}
        </div>
      </Strip>
    )
  }

  if (!reviewedOutHere) return null

  return (
    <Strip>
      <span className="text-muted-foreground">Reviewed · out of the Review queue</span>
      {preload}
      {after !== null && (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto px-3 text-xs leading-4"
          onClick={() => props.onOpen(after.pullRequest.ref)}
        >
          Next PR
        </Button>
      )}
    </Strip>
  )
}

function Preload(props: { pullRequest: PullRequestRef }) {
  useAtomMount(preloadAtom(props.pullRequest))
  useAtomMount(tourStates(props.pullRequest))
  useAtomMount(agentReviewStates(props.pullRequest))

  return null
}

function AddToReviewQueue() {
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="px-3 text-xs leading-4 text-muted-foreground"
          />
        }
      >
        <ListPlus aria-hidden />
        Add
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96">
        <ReviewQueueField onQueued={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

function Strip(props: { children: ReactNode }) {
  const search = useAtomValue(listSearchAtom)

  return (
    <section
      aria-label="Review queue"
      className="flex h-10 shrink-0 items-center gap-3 border-b bg-muted/40 px-6 text-sm"
    >
      <Link
        to="/reviews"
        search={{ ...search, list: "queue" }}
        className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium hover:bg-muted"
      >
        <ListOrdered className="size-4 text-muted-foreground" aria-hidden />
        Review queue
      </Link>
      {props.children}
    </section>
  )
}
