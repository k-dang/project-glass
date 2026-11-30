import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type InboxThread,
  type Lead,
  LeadMark,
  type RequestPart,
  type Thread,
  type ThreadPullRequest,
} from "@glass/contracts"
import { Link, useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { Exit, Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  Anchor,
  Archive,
  Bird,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  Compass,
  Flame,
  Gem,
  GitPullRequest,
  Leaf,
  type LucideIcon,
  Mountain,
  Rocket,
} from "lucide-react"
import { type ReactNode, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Textarea } from "@/components/ui/textarea"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { threadsInInboxAtom } from "./inboxArea"
import { settledProblem } from "./problems"
import { RequestCard } from "./RequestCard"
import { SidePanel } from "./SidePanel"
import { checksLabels, mergedLabel, StatusIcon, warningTone } from "./status"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { useThreadPullRequest } from "./ThreadPullRequest"
import {
  changeLeadAtom,
  retireLeadAtom,
  threadPullRequestsAtom,
  threadsAtom,
  workingThreadsAtom,
} from "./threadsArea"

interface Look {
  readonly label: string
  readonly icon: LucideIcon
  readonly tone: string
}

export type LeadThread = Thread & { readonly lead: Lead }

export const isLead = (thread: Thread): thread is LeadThread => thread.lead !== null

const leadMarks: Record<LeadMark, Look> = {
  compass: { label: "Compass", icon: Compass, tone: "bg-violet-500" },
  anchor: { label: "Anchor", icon: Anchor, tone: "bg-teal-500" },
  flame: { label: "Flame", icon: Flame, tone: "bg-orange-500" },
  leaf: { label: "Leaf", icon: Leaf, tone: "bg-emerald-500" },
  mountain: { label: "Mountain", icon: Mountain, tone: "bg-sky-500" },
  rocket: { label: "Rocket", icon: Rocket, tone: "bg-rose-500" },
  gem: { label: "Gem", icon: Gem, tone: "bg-indigo-500" },
  bird: { label: "Bird", icon: Bird, tone: "bg-amber-500" },
}

export function Mark(props: { mark: LeadMark; className?: string | undefined }) {
  const { icon: Icon, tone } = leadMarks[props.mark]

  return (
    <span
      aria-hidden
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-md text-white",
        tone,
        props.className,
      )}
    >
      <Icon className="size-3" />
    </span>
  )
}

type Standing = "waiting" | "working" | "merged" | "pullRequest" | "finished"

export const standingLooks: Record<Standing, Look> = {
  waiting: { label: "Waiting on you", icon: CircleHelp, tone: warningTone },
  working: { label: "Working", icon: CircleDashed, tone: "text-sky-600 dark:text-sky-400" },
  merged: { ...mergedLabel, label: "Merged" },
  pullRequest: { label: "PR open", icon: GitPullRequest, tone: "text-added" },
  finished: { label: "Finished", icon: CircleCheck, tone: "text-muted-foreground" },
}

const noIds: ReadonlySet<string> = new Set()

const noPullRequests: ReadonlyMap<string, ThreadPullRequest> = new Map()

export const waitingRequests = (waiting: InboxThread | undefined): ReadonlyArray<RequestPart> =>
  waiting?.reasons.flatMap((reason) =>
    Predicate.isTagged(reason, "WaitingRequests") ? reason.requests : [],
  ) ?? []

export const standingsAtom = Atom.make((get) => {
  const waiting = get(threadsInInboxAtom)
  const working = Option.getOrElse(AsyncResult.value(get(workingThreadsAtom)), () => noIds)

  const pullRequests = Option.getOrElse(
    AsyncResult.value(get(threadPullRequestsAtom)),
    () => noPullRequests,
  )

  return (threadId: string): Standing => {
    if (waitingRequests(waiting.get(threadId)).length > 0) return "waiting"

    if (working.has(threadId)) return "working"

    const state = pullRequests.get(threadId)?.state

    return Match.value(state).pipe(
      Match.when(Predicate.isTagged("Merged"), () => "merged" as const),
      Match.when(Predicate.isTagged("Open"), () => "pullRequest" as const),
      Match.orElse(() => "finished" as const),
    )
  }
})

export function StandingIcon(props: { standing: Standing; className?: string }) {
  const { icon: Icon, tone } = standingLooks[props.standing]

  return (
    <Icon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0",
        tone,
        props.standing === "working" &&
          "animate-spin [animation-duration:2.5s] motion-reduce:animate-none",
        props.className,
      )}
    />
  )
}

export function MarkPicker(props: {
  mark: LeadMark
  label: string
  onChange: (mark: LeadMark) => void
  className?: string
}) {
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            className="shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        <Mark mark={props.mark} className={props.className} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <fieldset aria-label="Marks" className="grid grid-cols-4 gap-1">
          {LeadMark.literals.map((mark) => (
            <button
              key={mark}
              type="button"
              aria-label={leadMarks[mark].label}
              aria-pressed={mark === props.mark}
              className="rounded-md p-1 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent"
              onClick={() => {
                setOpen(false)
                props.onChange(mark)
              }}
            >
              <Mark mark={mark} className="size-6" />
            </button>
          ))}
        </fieldset>
      </PopoverContent>
    </Popover>
  )
}

export function LeadTitle(props: { thread: LeadThread }) {
  const { thread } = props
  const { lead } = thread
  const change = useAtomSet(changeLeadAtom(thread.id))

  return (
    <h1 className="flex min-w-0 items-center gap-2">
      <MarkPicker
        mark={lead.mark}
        label={`Change ${thread.name}'s mark`}
        onChange={(mark) => change({ ...lead, mark })}
      />
      <span className="shrink-0 font-medium">{thread.name}</span>
      <span className="truncate text-xs text-muted-foreground" title={lead.mandate}>
        {lead.mandate}
      </span>
    </h1>
  )
}

export function StartedByLead(props: { lead: LeadThread }) {
  const { lead } = props

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: lead.id }}
      className="flex min-w-0 shrink items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Mark mark={lead.lead.mark} className="size-4" />
      <span className="truncate">{lead.name}</span>
    </Link>
  )
}

const overviewWidthAtom = Atom.make(352).pipe(Atom.keepAlive)

function Group(props: { label: string; count: number; children: ReactNode }) {
  if (props.count === 0) return null

  return (
    <section aria-label={props.label} className="flex flex-col gap-1">
      <h3 className="flex items-center gap-2 rounded-md bg-muted px-2 py-1 text-sm font-medium">
        {props.label}
        <span className="font-normal text-muted-foreground tabular-nums">{props.count}</span>
      </h3>
      {props.children}
    </section>
  )
}

const overviewRow =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"

function ThreadLine(props: { thread: Thread; standing: Standing }) {
  const pullRequest = useThreadPullRequest(props.thread.id)

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: props.thread.id }}
      aria-label={`${props.thread.name}, ${standingLooks[props.standing].label}`}
      className={overviewRow}
    >
      <StandingIcon standing={props.standing} />
      <span className="min-w-0 flex-1 truncate">{props.thread.name}</span>
      {pullRequest !== undefined && (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          #{pullRequest.ref.number}
        </span>
      )}
    </Link>
  )
}

function Asking(props: { thread: Thread; requests: ReadonlyArray<RequestPart> }) {
  const atoms = useMemo(() => threadAtoms(props.thread.id), [props.thread.id])

  return (
    <ThreadAtomsContext value={atoms}>
      <article aria-label={`${props.thread.name} asks`} className="flex flex-col gap-2 px-2 py-1.5">
        <Link
          to="/threads/$threadId"
          params={{ threadId: props.thread.id }}
          className="truncate text-sm font-medium underline-offset-2 hover:underline"
        >
          {props.thread.name}
        </Link>
        {props.requests.map((part) => (
          <RequestCard key={part.requestId} part={part} />
        ))}
      </article>
    </ThreadAtomsContext>
  )
}

function PullRequestLine(props: { pullRequest: ThreadPullRequest }) {
  const { ref, title, state } = props.pullRequest

  return (
    <Link
      to="/reviews/$owner/$repo/$number"
      params={ref}
      aria-label={`#${ref.number} ${title}`}
      className={overviewRow}
    >
      {Predicate.isTagged(state, "Open") && (
        <StatusIcon status={checksLabels[state.checks]} className="size-3.5 shrink-0" />
      )}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">#{ref.number}</span>
    </Link>
  )
}

function Mandate(props: { thread: LeadThread }) {
  const { thread } = props
  const { lead } = thread
  const saved = useAtomValue(changeLeadAtom(thread.id))
  const change = useAtomSet(changeLeadAtom(thread.id), { mode: "promiseExit" })
  const [draft, setDraft] = useState<string | null>(null)
  const problem = settledProblem(saved)

  const save = async () => {
    if (draft === null || draft.trim() === "") return

    if (Exit.isSuccess(await change({ ...lead, mandate: draft.trim() }))) setDraft(null)
  }

  return (
    <section aria-label="Mandate" className="flex flex-col gap-2 px-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">Mandate</h3>
        {draft === null && (
          <Button size="sm" variant="ghost" onClick={() => setDraft(lead.mandate)}>
            Edit
          </Button>
        )}
      </div>
      {draft === null ? (
        <p className="text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {lead.mandate}
        </p>
      ) : (
        <>
          <Textarea
            aria-label="Mandate"
            className="min-h-24 text-sm"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={saved.waiting || draft.trim() === ""}
              onClick={() => void save()}
            >
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </>
      )}
      {problem !== null && (
        <p role="alert" className="text-xs text-destructive">
          {problem.detail}
        </p>
      )}
    </section>
  )
}

function Retire(props: { thread: Thread }) {
  const { thread } = props
  const navigate = useNavigate()
  const retire = useAtomSet(retireLeadAtom(thread.id), { mode: "promiseExit" })
  const [confirming, setConfirming] = useState(false)

  const retireNow = async () => {
    setConfirming(false)

    if (Exit.isSuccess(await retire())) void navigate({ to: "/threads" })
  }

  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Retire ${thread.name}`}
        onClick={() => setConfirming(true)}
      >
        <Archive aria-hidden />
      </Button>
      <ConfirmationDialog
        open={confirming}
        title={`Retire ${thread.name}?`}
        description="It leaves the Threads list and stops hearing about its Threads and PRs. Glass keeps its transcript, and the Threads it started stay as they are."
        confirmLabel="Retire Lead"
        onConfirm={() => void retireNow()}
        onCancel={() => setConfirming(false)}
      />
    </>
  )
}

export function LeadOverview(props: { lead: LeadThread; onClose: () => void }) {
  const { lead } = props
  const listed = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const standingOf = useAtomValue(standingsAtom)
  const waiting = useAtomValue(threadsInInboxAtom)

  const pullRequests = Option.getOrElse(
    AsyncResult.value(useAtomValue(threadPullRequestsAtom)),
    () => noPullRequests,
  )

  const started = listed.filter(({ startedByLead }) => startedByLead === lead.id)

  const asking = started.flatMap((thread) => {
    const requests = waitingRequests(waiting.get(thread.id))

    return requests.length === 0 ? [] : [{ thread, requests }]
  })

  const open = started.flatMap(({ id }) => {
    const pullRequest = pullRequests.get(id)

    return pullRequest !== undefined && Predicate.isTagged(pullRequest.state, "Open")
      ? [pullRequest]
      : []
  })

  return (
    <SidePanel
      name="Overview"
      heading="Overview"
      width={overviewWidthAtom}
      actions={<Retire thread={lead} />}
      onClose={props.onClose}
    >
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-3 pb-16">
        <Mandate thread={lead} />
        <Group label="Needs you" count={asking.length}>
          {asking.map(({ thread, requests }) => (
            <Asking key={thread.id} thread={thread} requests={requests} />
          ))}
        </Group>
        <Group label="Threads" count={started.length}>
          <ul className="flex flex-col">
            {started.map((thread) => (
              <li key={thread.id}>
                <ThreadLine thread={thread} standing={standingOf(thread.id)} />
              </li>
            ))}
          </ul>
        </Group>
        <Group label="Pull requests" count={open.length}>
          <ul className="flex flex-col">
            {open.map((pullRequest) => (
              <li key={pullRequest.threadId}>
                <PullRequestLine pullRequest={pullRequest} />
              </li>
            ))}
          </ul>
        </Group>
        {started.length === 0 && (
          <p className="px-2 text-sm text-muted-foreground">
            No Threads yet. Message {lead.name} with what you want done.
          </p>
        )}
      </div>
    </SidePanel>
  )
}
