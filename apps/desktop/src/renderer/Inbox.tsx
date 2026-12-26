import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { InboxItem } from "@glass/contracts"
import { cn } from "cn"
import { AsyncResult, Atom } from "effect/reactivity"
import { Listbox, ListboxItem, ListboxItemIcon } from "@ui-sdk/react/listbox"
import { ChevronLeft, ChevronRight, Inbox as InboxIcon } from "lucide-react"
import { type ReactNode, useRef, useLayoutEffect } from "react"
import { Button } from "@/components/ui/button"
import { InboxHeadingCount } from "./InboxCount"
import { AnswerDraftsContext } from "./answerDraft"
import { InboxDetail } from "./InboxDetail"
import { contextOf, inboxDraftsAtom, ItemIcon, previewOf, titleOf, Waited } from "./inboxItem"
import { type InboxResult, watchedInboxAtom } from "./inboxArea"
import { ProblemAlert } from "./ProblemAlert"
import { streamProblem } from "./problems"
import { useSelectedKey } from "./useSelectedKey"
import { useMinuteClock } from "./age"

const pickedAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive)

const openedAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive)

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
    onSuccess: ({ value: items }) => items.length > 0 && props.children,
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
      value={item.id}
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

function EmptyInbox() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <span className="flex size-10 items-center justify-center rounded-full border bg-muted/50 text-muted-foreground">
        <InboxIcon className="size-5" aria-hidden />
      </span>
      <p className="text-sm text-muted-foreground">No outside agent is waiting on you.</p>
    </div>
  )
}

export function Inbox() {
  const status = useAtomValue(watchedInboxAtom)
  const now = useMinuteClock()
  const retry = useAtomRefresh(watchedInboxAtom)
  const items = AsyncResult.isSuccess(status) ? status.value : []
  const keys = items.map(({ id }) => id)
  const [selectedKey, setPicked] = useSelectedKey(pickedAtom, keys)
  const index = selectedKey === null ? -1 : keys.indexOf(selectedKey)
  const selected = items[index] ?? null
  const [opened, setOpened] = useAtom(openedAtom)

  useLayoutEffect(() => {
    if (selectedKey !== null && !opened.has(selectedKey))
      setOpened(new Set([...opened, selectedKey]))
  }, [selectedKey, opened, setOpened])

  const drafts = useAtomValue(inboxDraftsAtom)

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
            <Listbox
              aria-label="Requests"
              loop={false}
              value={selectedKey}
              onValueChange={(key) => key !== null && setPicked(key)}
              className="p-2 outline-none"
            >
              {items.map((item) => (
                <InboxRow
                  key={item.id}
                  selected={selectedKey === item.id}
                  unread={!opened.has(item.id)}
                  item={item}
                  now={now}
                />
              ))}
            </Listbox>
          </InboxRows>
        </div>
      </div>
      <article className="flex min-w-0 flex-1 flex-col">
        {selected !== null && selectedKey !== null && (
          <>
            <header className="flex h-12 shrink-0 items-center gap-1 border-b pr-2 pl-4">
              <h2 className="mr-auto truncate text-sm font-semibold" title={titleOf(selected)}>
                {titleOf(selected)}
              </h2>
              <span className="text-xs text-muted-foreground tabular-nums">
                {index + 1} / {items.length}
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
                disabled={index === items.length - 1}
                aria-label="Next request"
                onClick={() => setPicked(keys[index + 1] ?? null)}
              >
                <ChevronRight />
              </Button>
            </header>
            <AnswerDraftsContext value={{ conversation: selectedKey, drafts }}>
              <InboxDetail key={selectedKey} item={selected} now={now} />
            </AnswerDraftsContext>
          </>
        )}
        {AsyncResult.isSuccess(status) && items.length === 0 && <EmptyInbox />}
      </article>
    </div>
  )
}
