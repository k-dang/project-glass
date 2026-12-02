import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { type Thread, ThreadChanges as Changes, type Turn } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { FileDiff } from "lucide-react"
import { use, useCallback, useEffect, useMemo, useState } from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { ChangesWithFeedback, LoadProblem, useNoteOpen } from "./ChangesWithFeedback"
import { LineCounts, lineCountsOf } from "./LineCounts"
import { lastEndedOf } from "./ThreadFiles"
import { feedbackNotesAtom, threadChangesAtom, ThreadChangesKey } from "./threadsArea"
import { SidePanel, threadPaneWidthAtom } from "./SidePanel"
import { useShortcuts } from "./useShortcuts"
import { lineNotesOf, useFeedbackNotes, useNoteEditorOpen } from "./useFeedbackNotes"

export function ChangesPane(props: {
  thread: Thread
  turns: ReadonlyArray<Turn>
  wide: boolean
  onWideChange: (wide: boolean) => void
  onClose: () => void
}) {
  const { wide, onWideChange } = props

  useShortcuts([
    { key: "f", run: () => onWideChange(!wide) },
    ...(wide ? [{ key: "Escape", run: () => onWideChange(false) }] : []),
  ])

  return (
    <SidePanel
      name="Changes"
      heading="Changes"
      width={threadPaneWidthAtom}
      wide={wide}
      onClose={props.onClose}
    >
      <ThreadChanges
        thread={props.thread}
        turns={props.turns}
        wide={{ on: wide, onChange: onWideChange }}
      />
    </SidePanel>
  )
}

const latestChangesAtom = (threadId: string, turns: ReadonlyArray<Turn>) =>
  threadChangesAtom(new ThreadChangesKey({ threadId, lastEnded: lastEndedOf(turns) }))

function useLatestChanges(threadId: string, turns: ReadonlyArray<Turn>) {
  const atom = latestChangesAtom(threadId, turns)

  return { result: useAtomValue(atom), refresh: useAtomRefresh(atom) }
}

export function useRereadChanges(threadId: string, turns: ReadonlyArray<Turn>) {
  const registry = use(RegistryContext)
  const atom = latestChangesAtom(threadId, turns)

  return useCallback(() => registry.refresh(atom), [registry, atom])
}

function ThreadChanges(props: {
  thread: Thread
  turns: ReadonlyArray<Turn>
  wide: { on: boolean; onChange: (on: boolean) => void }
}) {
  const { thread } = props
  const { result: changes, refresh } = useLatestChanges(thread.id, props.turns)
  const notes = useAtomValue(feedbackNotesAtom(thread.id))
  const latest = Option.getOrNull(AsyncResult.value(changes))
  const fresh = AsyncResult.isSuccess(changes) && !changes.waiting ? changes.value : null
  const [opened, setOpened] = useState<Changes | null>(null)
  const [rereadLanded, setRereadLanded] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)

  if (opened === null && latest !== null) setOpened(latest)

  if (!rereadLanded && !changes.waiting && !AsyncResult.isInitial(changes)) {
    setRereadLanded(true)

    if (fresh !== null && !noteOpen && fresh.id !== opened?.id) setOpened(fresh)
  }

  const shown = opened ?? (AsyncResult.isFailure(changes) ? "unavailable" : "loading")

  const store = useFeedbackNotes(thread.id)
  const lineNotes = useMemo(() => lineNotesOf(store), [store])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {opened !== null && latest !== null && latest.id !== opened.id && (
        <div className="border-b px-6 py-3">
          <Alert role="note">
            <FileDiff aria-hidden />
            <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="min-w-0 flex-1 basis-48">
                The Thread has changed files since you opened these changes.
              </span>
              <Button variant="outline" size="sm" onClick={() => setOpened(latest)}>
                Show latest
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      )}
      <LoadProblem result={changes} retry={refresh} />
      <LoadProblem result={notes} retry={store.refresh} />
      {(shown !== "unavailable" || store.ready) && (
        <ChangesWithFeedback
          key={shown instanceof Changes ? shown.id : shown}
          changes={shown}
          store={lineNotes}
          sidebar={null}
          wide={props.wide}
          footer={<ReportNoteOpen threadId={thread.id} onChange={setNoteOpen} />}
        />
      )}
    </div>
  )
}

function ReportNoteOpen(props: { threadId: string; onChange: (open: boolean) => void }) {
  const { onChange } = props
  const noteOpen = useNoteOpen()

  useNoteEditorOpen(props.threadId, "changes", noteOpen === "saved")
  useEffect(() => onChange(noteOpen !== "none"), [noteOpen, onChange])

  return null
}

export function ThreadLineCounts(props: { threadId: string; turns: ReadonlyArray<Turn> }) {
  const latest = Option.getOrNull(
    AsyncResult.value(useLatestChanges(props.threadId, props.turns).result),
  )

  const [last, setLast] = useState<Changes | null>(null)

  if (latest !== null && latest !== last) setLast(latest)

  const counts = lineCountsOf(last?.files ?? [])

  return (
    counts.additions + counts.deletions > 0 && (
      <span className="ml-auto">
        <LineCounts {...counts} />
      </span>
    )
  )
}
