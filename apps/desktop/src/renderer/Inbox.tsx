import { useAtom, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  AllowRequest,
  type InboxGroup,
  type InboxItem,
  inboxGroupOf,
  inboxGroups,
} from "@glass/contracts"
import { cn } from "cn"
import { Equivalence, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Listbox, ListboxItem, ListboxItemIcon } from "@ui-sdk/react/listbox"
import { ChevronDown, ChevronLeft, ChevronRight, Inbox as InboxIcon } from "lucide-react"
import { type ReactNode, useState, useRef, useLayoutEffect } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ThreadRequest, answerRequestAtom } from "./threadsArea"
import { InboxHeadingCount } from "./InboxCount"
import { type AnswerDrafts, AnswerDraftsContext, draftKey } from "./answerDraft"
import { InboxDetail } from "./InboxDetail"
import {
  contextOf,
  firstPermission,
  groupLooks,
  type InboxAction,
  inboxItemKey,
  inboxKeys,
  ItemIcon,
  previewOf,
  requestKey,
  requestsOf,
  titleOf,
  turnSeenOf,
  Waited,
} from "./inboxItem"
import { markTurnSeenAtom, type InboxResult, shownInboxAtom, watchedInboxAtom } from "./inboxArea"
import { ProblemAlert } from "./ProblemAlert"
import { streamProblem } from "./problems"
import { useShortcuts } from "./useShortcuts"
import { useMinuteClock } from "./age"

const pickedAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive)

const draftsAtom = Atom.make((get) => {
  const drafts: AnswerDrafts = new Map()
  get.subscribe(watchedInboxAtom, (status) => {
    if (!AsyncResult.isSuccess(status)) return

    const pending = new Set(
      status.value.flatMap((item) => {
        const conversation = inboxItemKey(item)

        const ids = Predicate.isTagged(item, "AgentInput")
          ? [item.id]
          : requestsOf(item).map((part) => part.requestId)

        return ids.map((id) => draftKey(conversation, id))
      }),
    )

    for (const key of drafts.keys()) if (!pending.has(key)) drafts.delete(key)
  })

  return drafts
}).pipe(Atom.keepAlive)

const sameOrder = Equivalence.Array(Equivalence.String)

const nextRemaining = (
  previous: readonly string[],
  current: string | null,
  next: readonly string[],
): string | null => {
  if (next.length === 0) return null

  if (current !== null && next.includes(current)) return current

  if (current === null) return next[0] ?? null

  const at = previous.indexOf(current)
  const later = at === -1 ? undefined : previous.slice(at + 1).find((key) => next.includes(key))

  if (later !== undefined) return later

  const earlier = previous
    .slice(0, Math.max(at, 0))
    .toReversed()
    .find((key) => next.includes(key))

  return earlier ?? next[0] ?? null
}

interface GroupRows {
  readonly group: InboxGroup
  readonly rows: ReadonlyArray<InboxItem>
}

function InboxRows(props: { status: InboxResult; onRetry: () => void; children: ReactNode }) {
  return AsyncResult.match(props.status, {
    onInitial: () => (
      <output aria-busy className="block px-4 py-3 text-sm text-muted-foreground">
        Loading…
      </output>
    ),
    onFailure: ({ cause }) => (
      <div className="px-4 py-3">
        <ProblemAlert
          problem={streamProblem(cause)}
          action={{ label: "Retry", run: props.onRetry }}
        />
      </div>
    ),
    onSuccess: ({ value: items }) =>
      items.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">Nothing needs you right now.</p>
      ) : (
        props.children
      ),
  })
}

function InboxGroups(props: {
  groups: ReadonlyArray<GroupRows>
  opened: ReadonlySet<string>
  selectedKey: string | null
  folded: ReadonlySet<InboxGroup>
  now: Date
  onPick: (key: string) => void
  onFold: (group: InboxGroup) => void
}) {
  return props.groups.map(({ group, rows }) => {
    const open = !props.folded.has(group)
    const { label } = groupLooks[group]

    return (
      <Collapsible
        key={group}
        open={open}
        onOpenChange={() => props.onFold(group)}
        render={<section />}
        aria-label={label}
        className="pb-1"
      >
        <h2>
          <CollapsibleTrigger
            className={cn(
              "flex w-full items-center gap-2 px-4 pt-3 pb-1.5 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
              groupLooks[group].tone,
            )}
          >
            {label}
            <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span>
            <ChevronDown
              className={cn("ml-auto size-3.5 transition-transform", !open && "-rotate-90")}
              aria-hidden
            />
          </CollapsibleTrigger>
        </h2>
        <CollapsibleContent>
          <Listbox
            aria-label={label}
            loop={false}
            value={props.selectedKey}
            onValueChange={(key) => key !== null && props.onPick(key)}
            className="px-2 outline-none"
          >
            {rows.map((item) => (
              <InboxRow
                selected={props.selectedKey === inboxItemKey(item)}
                unread={!props.opened.has(requestKey(item))}
                key={inboxItemKey(item)}
                item={item}
                now={props.now}
              />
            ))}
          </Listbox>
        </CollapsibleContent>
      </Collapsible>
    )
  })
}

function InboxRow(props: { selected: boolean; unread: boolean; item: InboxItem; now: Date }) {
  const { item } = props
  const context = contextOf(item)
  const title = titleOf(item)
  const preview = previewOf(item)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (props.selected) ref.current?.scrollIntoView({ block: "nearest" })
  }, [props.selected])

  return (
    <ListboxItem
      ref={ref}
      value={inboxItemKey(item)}
      className="flex cursor-pointer flex-col gap-1 rounded-lg px-3 py-2.5 text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring data-[selected]:bg-info/10 dark:data-[selected]:bg-info/15"
    >
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <ListboxItemIcon>
          <ItemIcon item={item} className="size-4" />
        </ListboxItemIcon>
        <span className="min-w-0 flex-1 truncate" title={context}>
          {context}
        </span>
        <Waited since={item.since} now={props.now} />
      </span>
      <span
        className={cn("flex items-center gap-2", props.unread ? "font-semibold" : "font-medium")}
      >
        <span className="truncate" title={title}>
          {title}
        </span>
        {props.unread && (
          <span className="size-1.5 shrink-0 rounded-full bg-info">
            <span className="sr-only">Unread</span>
          </span>
        )}
      </span>
      <span className="truncate text-xs text-muted-foreground" title={preview}>
        {preview}
      </span>
    </ListboxItem>
  )
}

function InboxPane(props: {
  status: InboxResult
  selected: InboxItem | null
  actions: ReadonlyArray<InboxAction>
  now: Date
}) {
  return AsyncResult.match(props.status, {
    onInitial: () => null,
    onFailure: () => null,
    onSuccess: ({ value: items }) =>
      props.selected === null ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <span className="flex size-10 items-center justify-center rounded-full border bg-muted/50 text-muted-foreground">
            <InboxIcon className="size-5" aria-hidden />
          </span>
          <p className="text-sm text-muted-foreground">
            {items.length === 0
              ? "Nothing needs you right now."
              : "Select something that needs you."}
          </p>
        </div>
      ) : (
        <InboxDetail
          key={inboxItemKey(props.selected)}
          item={props.selected}
          now={props.now}
          actions={props.actions}
        />
      ),
  })
}

function useInboxActions(selected: InboxItem | null): ReadonlyArray<InboxAction> {
  const markTurnSeen = useAtomSet(markTurnSeenAtom)
  const permission = selected === null ? null : firstPermission(selected)

  const allow = useAtomSet(
    answerRequestAtom(
      new ThreadRequest({
        threadId: permission?.threadId ?? "",
        requestId: permission?.requestId ?? "",
      }),
    ),
  )

  if (selected === null) return []

  const seen = Predicate.isTagged(selected, "Thread") ? turnSeenOf(selected) : null
  const done = seen === null ? null : () => markTurnSeen(seen)

  return [
    ...(done === null ? [] : [{ key: "E" as const, label: "done", run: done }]),
    ...(permission === null
      ? []
      : [{ key: "A" as const, label: "allow", run: () => allow(AllowRequest.make({})) }]),
  ]
}

export function Inbox() {
  const status = useAtomValue(shownInboxAtom)
  const now = useMinuteClock()
  const retry = useAtomRefresh(watchedInboxAtom)

  const [folded, setFolded] = useState<ReadonlySet<InboxGroup>>(new Set())

  const items = AsyncResult.isSuccess(status) ? status.value : []

  const groups = inboxGroups.flatMap((group): ReadonlyArray<GroupRows> => {
    const rows = items.filter((item) => inboxGroupOf(item) === group)

    return rows.length === 0 ? [] : [{ group, rows }]
  })

  const flat = groups.flatMap(({ group, rows }) => (folded.has(group) ? [] : rows))

  const keys = flat.map(inboxItemKey)
  const [picked, setPicked] = useAtom(pickedAtom)
  const [previous, setPrevious] = useState(keys)
  const selectedKey = nextRemaining(previous, picked, keys)

  if (!sameOrder(previous, keys)) {
    setPrevious(keys)

    if (selectedKey !== picked) setPicked(selectedKey)
  }

  const index = selectedKey === null ? -1 : keys.indexOf(selectedKey)
  const selected = flat[index] ?? null
  const actions = useInboxActions(selected)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const active = selected && requestKey(selected)

  if (active && !opened.has(active)) {
    const next = new Set(items.map(requestKey).filter((key) => opened.has(key)))
    next.add(active)
    setOpened(next)
  }

  const drafts = useAtomValue(draftsAtom)

  const fold = (group: InboxGroup) =>
    setFolded((last) => {
      const next = new Set(last)

      if (!next.delete(group)) next.add(group)

      return next
    })

  useShortcuts(
    inboxKeys.map((key) => ({
      key,
      beforeWidgets: true,
      run: () => actions.find((action) => action.key === key)?.run(),
    })),
  )

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex w-2/5 max-w-sm shrink-0 flex-col border-r">
        <header className="flex h-12 shrink-0 items-center border-b px-4">
          <h1 className="text-base font-semibold">
            Inbox <InboxHeadingCount />
          </h1>
        </header>
        <div className="relative min-h-0 flex-1 overflow-y-auto">
          <InboxRows status={status} onRetry={retry}>
            <InboxGroups
              groups={groups}
              opened={opened}
              selectedKey={selectedKey}
              folded={folded}
              now={now}
              onPick={setPicked}
              onFold={fold}
            />
          </InboxRows>
        </div>
      </div>
      <article className="flex min-w-0 flex-1 flex-col">
        {selected && (
          <header className="flex h-12 shrink-0 items-center gap-1 border-b pr-2 pl-4">
            <h2 className="mr-auto truncate text-sm font-semibold" title={titleOf(selected)}>
              {titleOf(selected)}
            </h2>
            <span className="text-xs text-muted-foreground tabular-nums">
              {index + 1} / {flat.length}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={index <= 0}
              aria-label="Previous request"
              onClick={() => setPicked(keys[index - 1] ?? null)}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={index === flat.length - 1}
              aria-label="Next request"
              onClick={() => setPicked(keys[index + 1] ?? null)}
            >
              <ChevronRight />
            </Button>
          </header>
        )}
        <AnswerDraftsContext value={selectedKey ? { conversation: selectedKey, drafts } : null}>
          <InboxPane status={status} selected={selected} actions={actions} now={now} />
        </AnswerDraftsContext>
      </article>
    </div>
  )
}
