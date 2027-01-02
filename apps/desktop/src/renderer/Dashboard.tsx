import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { QueuedPullRequest } from "@glass/contracts"
import { Link, type LinkProps } from "@tanstack/react-router"
import type { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type ReactNode, useId } from "react"
import { ActivityChart } from "./ActivityChart"
import { ThreadContinueCard } from "./ThreadContinueCard"
import { ContinueCardLoading } from "./ContinueCard"
import { type BackendError, backendConnectedAtom } from "./backend"
import { Count, SectionLink } from "./Lists"
import { ProblemAlert } from "./ProblemAlert"
import { problemOf, streamProblem } from "./problems"
import { repositoryLabeller } from "./PullRequestRow"
import { savedReviewQueueAtom, watchedReviewQueueAtom } from "./reviewQueue"
import { ReviewQueueWorkStatus } from "./ReviewQueueWorkStatus"
import { ReviewContinueCard } from "./ReviewContinueCard"
import { defaultListSearch } from "./reviewsArea"
import { loadedPlacesAtom, savedDestinationsAtom, savedIn } from "./savedPlace"
import { openToDosAtom, savedToDosAtom } from "./toDoList"

const panelLimit = 5

const continueGrid = "grid gap-4 @3xl:grid-cols-2"

export function Dashboard() {
  return (
    <div
      data-slot="dashboard"
      data-backend-connected={useAtomValue(backendConnectedAtom)}
      className="page-content @container flex flex-col gap-6 py-6"
    >
      <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
      <Continue />
      <div className="grid gap-x-8 gap-y-6 @3xl:grid-cols-2">
        <ReviewQueuePanel />
        <ToDosPanel />
      </div>
      <ActivityChart />
    </div>
  )
}

function Continue() {
  const result = useAtomValue(savedDestinationsAtom)
  const retry = useAtomRefresh(loadedPlacesAtom)

  return (
    <section aria-labelledby="continue-heading" className="flex flex-col gap-3">
      <h2 id="continue-heading" className="text-base font-semibold">
        Continue where you left off
      </h2>
      {AsyncResult.builder(result)
        .onSuccess((destinations) => (
          <div className={continueGrid}>
            <ReviewContinueCard destination={savedIn(destinations, "reviews")} />
            <ThreadContinueCard destination={savedIn(destinations, "threads")} />
          </div>
        ))
        .onFailure((cause) => (
          <ProblemAlert problem={problemOf(cause)} action={{ label: "Retry", run: retry }} />
        ))
        .orElse(() => (
          <div className={continueGrid}>
            <ContinueCardLoading label="Loading your last pull request…" />
            <ContinueCardLoading label="Loading your last Thread…" />
          </div>
        ))}
    </section>
  )
}

function Panel<A>(props: {
  title: string
  link: LinkProps
  linkLabel: string
  result: AsyncResult.AsyncResult<ReadonlyArray<A>, BackendError | Cause.NoSuchElementError>
  retry: () => void
  loading: string
  empty: string
  children: (items: ReadonlyArray<A>) => ReactNode
}) {
  const id = useId()

  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <h2 id={id} className="text-base font-semibold">
          {props.title}
        </h2>
        <Count count={AsyncResult.isSuccess(props.result) ? props.result.value.length : 0} />
        <SectionLink link={props.link}>{props.linkLabel}</SectionLink>
      </div>
      <div className="border-t pt-1">
        {AsyncResult.builder(props.result)
          .onSuccess((items) =>
            items.length === 0 ? (
              <p className="py-2 text-sm text-muted-foreground">{props.empty}</p>
            ) : (
              props.children(items.slice(0, panelLimit))
            ),
          )
          .onFailure((cause) => (
            <ProblemAlert
              problem={streamProblem(cause)}
              action={{ label: "Retry", run: props.retry }}
            />
          ))
          .orElse(() => (
            <output aria-busy className="block py-2 text-sm text-muted-foreground">
              {props.loading}
            </output>
          ))}
      </div>
    </section>
  )
}

function ReviewQueuePanel() {
  return (
    <Panel
      title="Review queue"
      link={{ to: "/reviews", search: { ...defaultListSearch, list: "queue" } }}
      linkLabel="Go to the Review queue"
      result={useAtomValue(watchedReviewQueueAtom)}
      retry={useAtomRefresh(savedReviewQueueAtom)}
      loading="Loading the Review queue…"
      empty="Your Review queue is empty."
    >
      {(entries) => <ReviewQueueItems entries={entries} />}
    </Panel>
  )
}

function ReviewQueueItems(props: { entries: ReadonlyArray<QueuedPullRequest> }) {
  const repositoryLabel = repositoryLabeller(
    props.entries.map(({ pullRequest }) => pullRequest.ref),
  )

  return (
    <ol aria-label="Review queue">
      {props.entries.map((queued) => (
        <li key={queued.pullRequest.url}>
          <Link
            to="/reviews/$owner/$repo/$number"
            params={queued.pullRequest.ref}
            className="-mx-2 flex h-9 items-center gap-2.5 rounded-md px-2 text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">{queued.pullRequest.title}</span>{" "}
              <span className="text-xs text-muted-foreground">
                {repositoryLabel(queued.pullRequest.ref)}
              </span>
            </span>
            <ReviewQueueWorkStatus queued={queued} />
          </Link>
        </li>
      ))}
    </ol>
  )
}

function ToDosPanel() {
  return (
    <Panel
      title="To-dos"
      link={{ to: "/to-dos" }}
      linkLabel="Go to To-dos"
      result={useAtomValue(openToDosAtom)}
      retry={useAtomRefresh(savedToDosAtom)}
      loading="Loading to-dos…"
      empty="Nothing to do."
    >
      {(toDos) => (
        <ul aria-label="Open to-dos">
          {toDos.map((toDo) => (
            <li
              key={toDo.id}
              className="flex h-9 items-center gap-3 pl-1 text-sm before:size-1 before:shrink-0 before:rounded-full before:bg-muted-foreground"
            >
              <span className="truncate">{toDo.title}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
