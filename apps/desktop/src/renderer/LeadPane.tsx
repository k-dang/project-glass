import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { decisionSummary, type Note, type PullRequestRef, referenceKey } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { TabsIndicator, TabsList, TabsTab } from "@ui-sdk/react/tabs"
import { cn } from "cn"
import { Check, Undo2 } from "lucide-react"
import { type MouseEvent, type ReactNode, useContext, useState } from "react"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Age } from "./age"
import {
  type GroupedThread,
  groupedThreadsAtom,
  type LeadThreadGroup,
  leadRequestsAtom,
  minimisedAtom,
  selectedRequestAtom,
} from "./leadRequests"
import { type LeadPullRequest, pullRequestsOfLeadAtom } from "./leadPullRequests"
import { LeadNotes, useLeadNotes } from "./LeadNotes"
import { settle } from "./LeadSettling"
import { type ThreadWithLead, leadRow } from "./Leads"
import { useOpenDecision } from "./leadDecisions"
import { usePullRequestLabel } from "./pullRequestLabel"
import {
  busyThreadsAtom,
  requestNames,
  settledThreadsAtom,
  StandingIcon,
  standingLooksAtom,
  waitingLook,
  workingLook,
} from "./standing"
import { isAboutNoThread } from "./needsYou"
import { StatusIcon } from "./status"
import { isOpen, PullRequestLink } from "./ThreadPullRequest"
import { bringBackThread, type LeadPage, type LeadPlace, leadPlaceAtom } from "./threadsArea"

interface LeadWork {
  readonly lead: ThreadWithLead
  readonly notes: ReadonlyArray<Note>
}

const groupOrder: ReadonlyArray<LeadThreadGroup> = ["Open PRs", "In progress", "Settled"]

function PullRequestLine(props: { pullRequest: LeadPullRequest; name: string }) {
  const { ref, title, status } = props.pullRequest

  return (
    <PullRequestLink
      href={`https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`}
      pullRequest={ref}
      aria-label={`${props.name} ${title}, ${status.label}`}
      className={cn(leadRow, "items-start")}
    >
      <StatusIcon status={status} className="mt-0.5 size-3.5 shrink-0" />
      <TwoLines title={title}>{status.label}</TwoLines>
      <span className="shrink-0 text-xs/5 text-muted-foreground tabular-nums">{props.name}</span>
    </PullRequestLink>
  )
}

function Group(props: { label: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={props.label} className="flex flex-col gap-1">
      <div className="flex min-h-7 items-center gap-2 rounded-md bg-muted px-2 text-sm">
        <h3 className="font-medium">{props.label}</h3>
        <span className="text-muted-foreground tabular-nums">{props.count}</span>
      </div>
      <ul className="flex flex-col">{props.children}</ul>
    </section>
  )
}

function TwoLines(props: { title: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate font-medium">{props.title}</span>
      <span className="truncate text-xs text-muted-foreground">{props.children}</span>
    </span>
  )
}

function NeedsYou({ lead }: LeadWork) {
  const { requests, asked, asks } = useAtomValue(leadRequestsAtom(lead.id))
  const [selectedKey, select] = useAtom(selectedRequestAtom(lead.id))
  const setMinimised = useAtomSet(minimisedAtom(lead.id))
  const openerOf = useOpenDecision()

  if (asks.length === 0) return null

  const openDock = () => setMinimised(false)

  const rows = [
    ...requests.map(({ key, thread, started, part }) => ({
      key,
      look: { ...waitingLook, label: requestNames[part._tag] },
      title: thread.name,
      about: thread.id === started.id ? null : started.name,
      show: openDock,
    })),
    ...asked.map(({ key, item }) => {
      const summary = decisionSummary(item.question.decision)

      const [title, label] = isAboutNoThread(item)
        ? [summary, requestNames.Question]
        : [item.name, summary]

      return {
        key,
        look: { ...waitingLook, label },
        title,
        about: null,
        show: openerOf(item) ?? openDock,
      }
    }),
  ]

  return (
    <Group label="Needs you" count={asks.length}>
      {rows.map(({ key, look, title, about, show }) => (
        <li key={key}>
          <Button
            variant="bare"
            aria-current={key === selectedKey || undefined}
            className={cn(leadRow, "items-start aria-current:bg-accent @max-[22rem]:px-1")}
            onClick={() => {
              select(key)
              show()
            }}
          >
            <StandingIcon look={look} className="mt-0.5" />
            <TwoLines title={title}>
              <span className={cn("status-label font-medium", look.tone)}>{look.label}</span>
              {about !== null && ` · ${about}`}
            </TwoLines>
          </Button>
        </li>
      ))}
    </Group>
  )
}

function RowLine(props: {
  grouped: GroupedThread
  about: string | null
  nameOf: (ref: PullRequestRef) => string
}) {
  const { grouped, about, nameOf } = props
  const { thread, group, pullRequests } = grouped

  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn("font-medium break-words", group === "Settled" && "text-muted-foreground")}
        >
          {thread.name}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular-nums">
          {about !== null && <span className="break-words">{about}</span>}
          {pullRequests.map(({ ref, status }) => (
            <span key={referenceKey(ref)} className="flex items-center gap-1">
              <StatusIcon status={status} className="size-3 shrink-0" />
              {nameOf(ref)} {status.label}
            </span>
          ))}
        </span>
      </span>
      <Age at={thread.createdAt} className="shrink-0 text-xs text-muted-foreground tabular-nums" />
    </>
  )
}

interface ThreadRowProps {
  readonly grouped: GroupedThread
  readonly nameOf: (ref: PullRequestRef) => string
}

function ThreadRow(props: ThreadRowProps) {
  const { thread, pullRequests } = props.grouped
  const lookOf = useAtomValue(standingLooksAtom)
  const busy = useAtomValue(busyThreadsAtom, (ids) => ids.has(thread.id))
  const look = busy ? workingLook : lookOf(thread.id)

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: thread.id }}
      className={cn(leadRow, "items-start")}
    >
      <StandingIcon look={look} className="mt-0.5" />
      <RowLine {...props} about={pullRequests.length === 0 ? look.label : null} />
    </Link>
  )
}

function Empty(props: { children: ReactNode }) {
  return <p className="px-2 text-sm text-muted-foreground">{props.children}</p>
}

function ThreadsPage(props: LeadWork) {
  const { lead } = props
  const grouped = useAtomValue(groupedThreadsAtom(lead.id))
  const { asks } = useAtomValue(leadRequestsAtom(lead.id))
  const nameOf = usePullRequestLabel(lead.id)

  return (
    <>
      <NeedsYou {...props} />
      {groupOrder.map((group) => {
        const listed = grouped.filter((one) => one.group === group)

        return (
          listed.length > 0 && (
            <Group key={group} label={group} count={listed.length}>
              {listed.map((row) => (
                <li key={row.thread.id}>
                  <ThreadRow grouped={row} nameOf={nameOf} />
                </li>
              ))}
            </Group>
          )
        )
      })}
      {grouped.length === 0 && asks.length === 0 && (
        <Empty>No Threads yet. Message {lead.name} with what you want done.</Empty>
      )}
      <SettleRow lead={lead} />
    </>
  )
}

function PullRequestsPage({ lead }: LeadWork) {
  const all = useAtomValue(pullRequestsOfLeadAtom(lead.id))
  const nameOf = usePullRequestLabel(lead.id)

  if (all.length === 0) return <Empty>No pull requests yet.</Empty>

  return (
    <ul aria-label="Pull requests" className="flex flex-col">
      {all.map((pullRequest) => (
        <li key={referenceKey(pullRequest.ref)}>
          <PullRequestLine pullRequest={pullRequest} name={nameOf(pullRequest.ref)} />
        </li>
      ))}
    </ul>
  )
}

const leadPages: Record<
  LeadPage,
  { readonly label: string; readonly Content: (props: LeadWork) => ReactNode }
> = {
  threads: { label: "Threads", Content: ThreadsPage },
  pullRequests: { label: "Pull requests", Content: PullRequestsPage },
  notes: { label: "Notes", Content: LeadNotes },
}

const pageOrder: ReadonlyArray<LeadPage> = ["threads", "pullRequests", "notes"]

const pageTab =
  "flex h-full shrink-0 cursor-pointer items-center gap-1 rounded-sm @max-[25rem]:gap-0.75 px-(--tab-inset) text-xs whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-selected:text-foreground"

function PageTabs(props: {
  place: LeadPlace
  counts: Record<LeadPage, number>
  onOpen: (place: LeadPlace) => void
}) {
  const { place, counts, onOpen } = props
  const [slidTo, setSlidTo] = useState<LeadPlace | null>(null)

  const pressOpens = (next: LeadPlace) => (event: MouseEvent) => {
    const byPointer = event.detail > 0
    onOpen(next)

    if (byPointer) setSlidTo(next)
  }

  return (
    <TabsList
      aria-label="Lead pages"
      className="relative no-scrollbar flex h-9 shrink-0 gap-0.5 overflow-x-auto border-b px-2 [--tab-inset:--spacing(2)] @max-[25rem]:gap-0 @max-[25rem]:pr-0 @max-[25rem]:pl-1 @max-[25rem]:[--tab-inset:--spacing(1)]"
    >
      {pageOrder.map((page) => (
        <TabsTab
          key={page}
          value={page}
          className={cn(pageTab, "group/page-tab")}
          onClick={pressOpens({ page })}
        >
          <span
            data-label={leadPages[page].label}
            className="flex flex-col group-aria-selected/page-tab:font-medium after:invisible after:h-0 after:overflow-hidden after:font-medium after:content-[attr(data-label)]"
          >
            {leadPages[page].label}
          </span>{" "}
          {counts[page] > 0 && (
            <span className="text-muted-foreground tabular-nums">{counts[page]}</span>
          )}
        </TabsTab>
      ))}
      <TabsIndicator
        onTransitionEnd={() => setSlidTo(null)}
        className={cn(
          "pointer-events-none absolute bottom-0 left-0 h-0.5 w-px origin-left transform-[translateX(calc(var(--active-tab-left)+var(--tab-inset)))_scaleX(calc((var(--active-tab-width)-2*var(--tab-inset))/1px))] bg-foreground",
          slidTo === place &&
            "transition-transform duration-180 ease-in-out motion-reduce:transition-none",
        )}
      />
    </TabsList>
  )
}

function SettleRow(props: { lead: ThreadWithLead }) {
  const { lead } = props
  const registry = useContext(RegistryContext)
  const settled = useAtomValue(settledThreadsAtom, (ids) => ids.has(lead.id))
  const Icon = settled ? Undo2 : Check

  return (
    <Button
      variant="bare"
      className={cn(leadRow, "mt-auto text-muted-foreground hover:text-foreground")}
      onClick={() => void (settled ? bringBackThread : settle)(registry, lead)}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {settled ? "Bring back" : "Settle"} {lead.name}
      </span>
    </Button>
  )
}

export function LeadPane({ lead }: { lead: ThreadWithLead }) {
  const [place, setPlace] = useAtom(leadPlaceAtom(lead.id))
  const grouped = useAtomValue(groupedThreadsAtom(lead.id))
  const { asks } = useAtomValue(leadRequestsAtom(lead.id))
  const notes = useLeadNotes(lead.id)
  const openPullRequests = useAtomValue(pullRequestsOfLeadAtom(lead.id)).filter(isOpen)
  const { Content } = leadPages[place.page]

  return (
    <Tabs value={place.page} className="@container min-h-0 flex-1 gap-0">
      <PageTabs
        place={place}
        counts={{
          threads: asks.length + grouped.filter(({ group }) => group !== "Settled").length,
          pullRequests: openPullRequests.length,
          notes: notes.length,
        }}
        onOpen={setPlace}
      />
      <TabsContent
        key={place.page}
        value={place.page}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 @max-[22rem]:px-2"
      >
        <Content lead={lead} notes={notes} />
      </TabsContent>
    </Tabs>
  )
}
