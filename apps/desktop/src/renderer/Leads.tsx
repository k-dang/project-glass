import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react"
import { type Lead, type Thread, workplaceOf } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { FolderGit2 } from "lucide-react"
import { useContext } from "react"
import { Mark, MarkPicker } from "./leadMark"
import { changeLead, leadPlaceAtom, repositoryName, threadsOfLeadAtom } from "./threadsArea"

export type ThreadWithLead = Thread & { readonly lead: Lead }

export const isLead = (thread: Thread): thread is ThreadWithLead => thread.lead !== null

export function LeadTitle(props: { thread: ThreadWithLead }) {
  const { thread } = props
  const { lead } = thread
  const registry = useContext(RegistryContext)

  return (
    <h1 className="flex min-w-0 items-center gap-2">
      <MarkPicker
        lead={lead}
        label={`Change ${thread.name}'s mark`}
        onChange={(change) => void changeLead(registry, thread, change)}
      />
      <span className="max-w-1/2 shrink-0 truncate font-medium" title={thread.name}>
        {thread.name}
      </span>
      <span className="flex min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground">
        <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{repositoryName(workplaceOf(thread))}</span>
      </span>
    </h1>
  )
}

const startedByLink =
  "flex min-w-0 shrink items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"

export function StartedByLink({ starter }: { starter: Thread }) {
  return (
    <Link to="/threads/$threadId" params={{ threadId: starter.id }} className={startedByLink}>
      {isLead(starter) ? (
        <>
          <Mark lead={starter.lead} className="size-4" />
          <span className="truncate">{starter.name}</span>
        </>
      ) : (
        <span className="truncate">Started by {starter.name}</span>
      )}
    </Link>
  )
}

export const leadRow =
  "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"

export const useOpenNotStarted = (leadId: string, openPane: () => void) => {
  const all = useAtomValue(threadsOfLeadAtom(leadId))
  const show = useAtomSet(leadPlaceAtom(leadId))

  return (threadId: string) =>
    all.some(({ id, unstarted }) => id === threadId && unstarted !== null)
      ? () => {
          show({ page: "threads", notStarted: threadId })
          openPane()
        }
      : null
}
