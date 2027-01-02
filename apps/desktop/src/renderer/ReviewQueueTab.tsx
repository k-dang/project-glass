import { RegistryContext, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  findPullRequestReferences,
  type PullRequestRef,
  type QueuedPullRequest,
  referenceText,
} from "@glass/contracts"
import { cn } from "cn"
import { Exit } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ListPlus, X } from "lucide-react"
import { type ClipboardEvent, type FormEvent, useContext, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { TabsTrigger } from "@/components/ui/tabs"
import { Count, Empty } from "./Lists"
import { ProblemAlert } from "./ProblemAlert"
import { describeError, type Problem, problemOf, problemText, streamProblem } from "./problems"
import {
  PullRequestRow,
  reviewQueueColumns,
  repositoryLabeller,
  subgridRow,
} from "./PullRequestRow"
import {
  addToReviewQueueAtom,
  describeAddition,
  reviewQueueRefreshProblemAtom,
  removeFromReviewQueue,
  savedReviewQueueAtom,
  watchedReviewQueueAtom,
} from "./reviewQueue"
import { ReviewQueueWorkStatus } from "./ReviewQueueWorkStatus"

export function ReviewQueueTabTrigger() {
  const saved = useAtomValue(watchedReviewQueueAtom)

  return (
    <TabsTrigger value="queue" className="flex-none px-2">
      Review queue
      <Count count={AsyncResult.isSuccess(saved) ? saved.value.length : 0} />
    </TabsTrigger>
  )
}

export function ReviewQueueTab(props: { onOpen: (pullRequest: PullRequestRef) => void }) {
  const saved = useAtomValue(savedReviewQueueAtom)
  const retry = useAtomRefresh(savedReviewQueueAtom)
  const notRefreshed = useAtomValue(reviewQueueRefreshProblemAtom)

  return (
    <div className="flex flex-col gap-2 pt-4">
      <ReviewQueueField />
      {AsyncResult.builder(saved)
        .onInitial(() => (
          <output aria-busy className="py-6 text-sm text-muted-foreground">
            Loading the Review queue…
          </output>
        ))
        .onFailure((cause) => (
          <ProblemAlert problem={streamProblem(cause)} action={{ label: "Retry", run: retry }} />
        ))
        .onSuccess((entries) =>
          entries.length === 0 ? (
            <Empty title="Your Review queue is empty">
              <p>Paste PR links into the field above, one at a time or a whole message at once.</p>
            </Empty>
          ) : (
            <ol aria-label="Review queue" className={cn("grid gap-x-2.5", reviewQueueColumns)}>
              <ReviewQueueRows
                entries={entries}
                notRefreshed={notRefreshed}
                onOpen={props.onOpen}
              />
            </ol>
          ),
        )
        .render()}
    </div>
  )
}

function ReviewQueueRows(props: {
  entries: ReadonlyArray<QueuedPullRequest>
  notRefreshed: Problem | undefined
  onOpen: (pullRequest: PullRequestRef) => void
}) {
  const now = new Date()

  const repositoryLabel = repositoryLabeller(
    props.entries.map(({ pullRequest }) => pullRequest.ref),
  )

  return props.entries.map((queued) => (
    <ReviewQueueRow
      key={queued.pullRequest.url}
      queued={queued}
      repository={repositoryLabel(queued.pullRequest.ref)}
      problem={queued.problem === null ? undefined : describeError(queued.problem)}
      dimmed={queued.problem !== null || props.notRefreshed !== undefined}
      now={now}
      onOpen={props.onOpen}
    />
  ))
}

function ReviewQueueRow(props: {
  queued: QueuedPullRequest
  repository: string
  problem: Problem | undefined
  dimmed: boolean
  now: Date
  onOpen: (pullRequest: PullRequestRef) => void
}) {
  const registry = useContext(RegistryContext)
  const { pullRequest, openedSinceQueued, state } = props.queued

  return (
    <li
      className={cn(
        subgridRow,
        "group/row relative hover:[&_time]:invisible has-focus-visible:[&_time]:invisible",
      )}
    >
      <PullRequestRow
        pullRequest={pullRequest}
        state={state}
        dimmed={props.dimmed}
        notRefreshed={props.problem}
        now={props.now}
        repository={props.repository}
        onOpen={props.onOpen}
        marker={
          !openedSinceQueued && (
            <span className="relative col-start-1 self-center">
              <span className="absolute top-1/2 -left-3 size-1.5 -translate-y-1/2 rounded-full bg-info" />
              <span className="sr-only">Not opened</span>
            </span>
          )
        }
        afterStatus={<ReviewQueueWorkStatus queued={props.queued} />}
      />
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Remove ${referenceText(pullRequest.ref)} from the Review queue`}
        onClick={() => void removeFromReviewQueue(registry, pullRequest.ref)}
        className="absolute top-1/2 right-1.5 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100"
      >
        <X aria-hidden />
      </Button>
    </li>
  )
}

export function ReviewQueueField(props: { onQueued?: () => void }) {
  const result = useAtomValue(addToReviewQueueAtom)
  const add = useAtomSet(addToReviewQueueAtom, { mode: "promiseExit" })
  const [text, setText] = useState("")
  const [notALink, setNotALink] = useState(false)
  const adding = result.waiting

  const queue = async (references: ReadonlyArray<PullRequestRef>, entered: string) => {
    setNotALink(false)
    setText(entered)
    const exit = await add(references)

    if (!Exit.isSuccess(exit)) return

    const { added, alreadyQueued, notFound } = exit.value

    if (added.length + alreadyQueued.length > 0) setText("")

    if (alreadyQueued.length === 0 && notFound.length === 0) props.onQueued?.()
  }

  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text")
    const references = findPullRequestReferences(pasted)

    if (references.length === 0 || adding) return

    event.preventDefault()
    void queue(references, pasted)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()

    if (adding || text.trim() === "") return

    const references = findPullRequestReferences(text)

    if (references.length === 0) setNotALink(true)
    else void queue(references, text)
  }

  const outcome = AsyncResult.match(result, {
    onInitial: () => "",
    onFailure: ({ cause }) => problemText(problemOf(cause)),
    onSuccess: ({ value }) => describeAddition(value),
  })

  const note = notALink ? "Not a PR link" : adding ? "Looking up PRs on GitHub…" : outcome

  return (
    <form onSubmit={submit} className="flex flex-col gap-1">
      <div className="relative">
        <ListPlus
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          aria-label="Add to the Review queue"
          placeholder="Paste PR links to queue them"
          value={text}
          readOnly={adding}
          aria-busy={adding}
          onChange={(event) => setText(event.target.value)}
          onPaste={paste}
          spellCheck={false}
          className="h-8 pl-8"
        />
      </div>
      <output
        aria-label="Review queue field status"
        className="min-h-4 px-1 text-xs text-muted-foreground"
      >
        {note}
      </output>
    </form>
  )
}
