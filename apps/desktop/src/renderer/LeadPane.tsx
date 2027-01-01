import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { decisionSummary, type Note, referenceKey } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { TabsIndicator, TabsList, TabsTab } from "@ui-sdk/react/tabs"
import { cn } from "cn"
import { Check, Undo2 } from "lucide-react"
import { Atom } from "effect/reactivity"
import { type MouseEvent, type ReactNode, useContext, useState } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { FoldedSectionTrigger } from "./FoldedSectionTrigger"
import { Age } from "./age"
import {
  type GroupedThread,
  groupedThreadsAtom,
  type LeadThreadGroup,
  leadRequestsAtom,
  minimisedAtom,
  selectedRequestAtom,
} from "./leadRequests"
import {
  type LeadPullRequest,
  openPullRequestCountAtom,
  pullRequestsOfLeadAtom,
} from "./leadPullRequests"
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
import { PullRequestLink } from "./ThreadPullRequest"
import { bringBackThread, type LeadPage, leadPageAtom } from "./threadsArea"

interface LeadWork {
  readonly lead: ThreadWithLead
  readonly notes: ReadonlyArray<Note>
}

const groupOrder: ReadonlyArray<LeadThreadGroup> = ["In progress", "Settled"]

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

const groupOpenAtom = Atom.family((_key: string) => Atom.make(true).pipe(Atom.keepAlive))

function Group(props: { leadId: string; label: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useAtom(groupOpenAtom(`${props.leadId}:${props.label}`))

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={<section />}
      aria-label={props.label}
      className="flex flex-col gap-1"
    >
      <h3 className="group/section">
        <FoldedSectionTrigger name={props.label} count={props.count} />
      </h3>
      <CollapsibleContent render={<ul />} className="flex flex-col">
        {props.children}
      </CollapsibleContent>
    </Collapsible>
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
      label: requestNames[part._tag],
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
        label,
        title,
        about: null,
        show: item.question.planDoc === undefined ? openDock : (openerOf(item) ?? openDock),
      }
    }),
  ]

  return (
    <Group leadId={lead.id} label="Needs you" count={asks.length}>
      {rows.map(({ key, label, title, about, show }) => (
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
            <StandingIcon look={waitingLook} className="mt-0.5" />
            <TwoLines title={title}>
              <span className={cn("status-label font-medium", waitingLook.tone)}>{label}</span>
              {about !== null && ` · ${about}`}
            </TwoLines>
          </Button>
        </li>
      ))}
    </Group>
  )
}

function ThreadRow({ thread, group }: GroupedThread) {
  const ownLook = useAtomValue(standingLooksAtom, (lookOf) => lookOf(thread.id))
  const busy = useAtomValue(busyThreadsAtom, (ids) => ids.has(thread.id))
  const look = busy ? workingLook : ownLook

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: thread.id }}
      className={cn(leadRow, "items-start")}
    >
      <StandingIcon look={look} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn("font-medium break-words", group === "Settled" && "text-muted-foreground")}
        >
          {thread.name}
        </span>
        <span className="text-xs text-muted-foreground">{look.label}</span>
      </span>
      <Age at={thread.createdAt} className="shrink-0 text-xs text-muted-foreground tabular-nums" />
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

  return (
    <>
      <NeedsYou {...props} />
      {groupOrder.map((group) => {
        const listed = grouped.filter((one) => one.group === group)

        return (
          listed.length > 0 && (
            <Group key={group} leadId={lead.id} label={group} count={listed.length}>
              {listed.map((row) => (
                <li key={row.thread.id}>
                  <ThreadRow {...row} />
                </li>
              ))}
            </Group>
          )
        )
      })}
      {grouped.length === 0 && asks.length === 0 && (
        <Empty>No Threads yet. Message {lead.name} with what you want done.</Empty>
      )}
      <SettleLeadButton lead={lead} />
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
  page: LeadPage
  counts: Record<LeadPage, number>
  onOpen: (page: LeadPage) => void
}) {
  const { page: open, counts, onOpen } = props
  const [slidTo, setSlidTo] = useState<LeadPage | null>(null)

  const pressOpens = (next: LeadPage) => (event: MouseEvent) => {
    const byPointer = event.detail > 0
    onOpen(next)

    if (byPointer && next !== open) setSlidTo(next)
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
          onClick={pressOpens(page)}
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
          "pointer-events-none absolute bottom-0 left-[calc(var(--active-tab-left)+var(--tab-inset))] h-0.5 w-[calc(var(--active-tab-width)-2*var(--tab-inset))] bg-foreground",
          // WARNING: Sliding with transform runs on Chromium's compositor, which leaves white specks behind when another click cuts the slide short.
          slidTo === open &&
            "transition-[left,width] duration-180 ease-in-out motion-reduce:transition-none",
        )}
      />
    </TabsList>
  )
}

function SettleLeadButton(props: { lead: ThreadWithLead }) {
  const { lead } = props
  const registry = useContext(RegistryContext)
  const settled = useAtomValue(settledThreadsAtom, (ids) => ids.has(lead.id))
  const Icon = settled ? Undo2 : Check

  return (
    <Button
      variant="ghost"
      size="sm"
      className="mt-auto max-w-full self-end text-muted-foreground"
      onClick={() => void (settled ? bringBackThread : settle)(registry, lead)}
    >
      <Icon aria-hidden />
      <span className="min-w-0 truncate">
        {settled ? "Bring back" : "Settle"} {lead.name}
      </span>
    </Button>
  )
}

export function LeadPane({ lead }: { lead: ThreadWithLead }) {
  const [page, setPage] = useAtom(leadPageAtom(lead.id))
  const grouped = useAtomValue(groupedThreadsAtom(lead.id))
  const { asks } = useAtomValue(leadRequestsAtom(lead.id))
  const notes = useLeadNotes(lead.id)
  const openPullRequests = useAtomValue(openPullRequestCountAtom(lead.id))
  const { Content } = leadPages[page]

  return (
    <Tabs value={page} className="@container min-h-0 flex-1 gap-0">
      <PageTabs
        page={page}
        counts={{
          threads: asks.length + grouped.filter(({ group }) => group !== "Settled").length,
          pullRequests: openPullRequests,
          notes: notes.length,
        }}
        onOpen={setPage}
      />
      <TabsContent
        key={page}
        value={page}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 @max-[22rem]:px-2"
      >
        <Content lead={lead} notes={notes} />
      </TabsContent>
    </Tabs>
  )
}
