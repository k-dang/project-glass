import type { ChangedFile } from "@glass/contracts"
import type { AnnotationSide } from "@pierre/diffs"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { FolderTree, History, MessageSquareText, PanelLeft } from "lucide-react"
import { createContext, type ReactNode, useContext, useId, useMemo, useRef, useState } from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import type { BackendError } from "./backend"
import { ChangedFilesTree } from "./ChangedFilesTree"
import {
  type Display,
  defaultDisplay,
  DiffView,
  changeAllInPlace,
  useOpenedFiles,
  type ViewHandle,
} from "./ChangedFilesView"
import { isSmallChange, layOut, noneCollapsedWhenSuggested } from "./changesView"
import { useRetainDiffCache } from "./diffCache"
import { ChangesToolbar } from "./ChangesToolbar"
import { type FeedbackAnnotation, isOlder } from "./feedbackLines"
import { FilePanelTabsList, FilePanelTabTrigger } from "./FilePanelTabs"
import { plural } from "./plural"
import { ProblemAlert } from "./ProblemAlert"
import { problemOf } from "./problems"
import { type NoteOpen, useFeedbackComposer } from "./useFeedbackComposer"
import type { LineNotesEditor } from "./useFeedbackNotes"

export type SidebarTab = "files" | "feedback"

const NoteOpenContext = createContext<NoteOpen>("none")

export const useNoteOpen = () => useContext(NoteOpenContext)

export function ChangesWithFeedback(props: {
  changes:
    | { readonly id: string; readonly files: ReadonlyArray<ChangedFile> }
    | "loading"
    | "unavailable"
  store: LineNotesEditor
  sidebar: { tab: SidebarTab; onTabChange: (tab: SidebarTab) => void } | null
  wide: { on: boolean; onChange: (on: boolean) => void } | null
  footer: ReactNode
}) {
  const { changes, store, sidebar } = props
  const read = changes === "loading" || changes === "unavailable" ? null : changes
  const changesId = read?.id ?? null
  const layout = useMemo(() => layOut(read?.files ?? [], changesId ?? undefined), [read, changesId])
  useRetainDiffCache(layout.files)

  const [filePanelOpen, setFilePanelOpen] = useState(true)
  const filePanelId = useId()
  const [display, setDisplay] = useState<Display>(defaultDisplay)

  const view = useRef<ViewHandle<FeedbackAnnotation>>(null)
  const viewOf = () => view.current

  const { all, showAll, opened, setFilesOpen } = useOpenedFiles(
    viewOf,
    sidebar === null ? "suggested" : "expanded",
  )

  const older = store.notes.filter((note) => isOlder(note, changesId)).length

  const withoutNotes = useMemo(() => {
    const noted = new Set(
      store.notes.filter((note) => !isOlder(note, changesId)).map(({ path }) => path),
    )

    return new Set(layout.files.map(({ file }) => file.path).filter((path) => !noted.has(path)))
  }, [store.notes, changesId, layout])

  const collapsedWhenSuggested = isSmallChange(read?.files ?? [])
    ? noneCollapsedWhenSuggested
    : withoutNotes

  const setFileOpen = (path: string, open: boolean) => setFilesOpen([path], open)

  const openFile = (path: string) => setFilesOpen([path], true)

  const showFile = (path: string, behavior: "instant" | "smooth") => {
    openFile(path)
    view.current?.scrollTo({ type: "item", id: path, align: "start", behavior })
  }

  const reveal = (
    path: string,
    lineNumber: number,
    side: AnnotationSide,
    align: "center" | "nearest",
  ) => {
    openFile(path)
    view.current?.scrollTo({ type: "line", id: path, lineNumber, side, align })
  }

  const feedback = useFeedbackComposer({ changesId, store, layout, reveal })

  const filePanelLabel = filePanelOpen ? "Hide file panel" : "Show file panel"

  const empty =
    changes === "loading" || layout.files.length > 0 ? null : (
      <p className="px-4 py-6 text-sm text-muted-foreground">
        {changes === "unavailable" ? "Glass couldn't read these changes." : "No files changed."}
      </p>
    )

  return (
    <div className="flex min-h-0 flex-1">
      {sidebar !== null && (
        <aside
          id={filePanelId}
          aria-label="Changed files"
          className={cn("flex w-80 shrink-0 flex-col border-r", !filePanelOpen && "hidden")}
        >
          <Tabs
            value={sidebar.tab}
            onValueChange={sidebar.onTabChange}
            className="min-h-0 flex-1 gap-0"
          >
            <FilePanelTabsList>
              <FilePanelTabTrigger value="files" icon={FolderTree}>
                Files
              </FilePanelTabTrigger>
              <FilePanelTabTrigger value="feedback" icon={MessageSquareText}>
                Feedback
                {store.notes.length > 0 && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {store.notes.length}
                  </span>
                )}
              </FilePanelTabTrigger>
            </FilePanelTabsList>
            <TabsContent value="files" keepMounted className="flex min-h-0 flex-col">
              {changes === "loading"
                ? null
                : (empty ?? (
                    <ChangedFilesTree layout={layout} onSelect={showFile} viewedFiles={null} />
                  ))}
            </TabsContent>
            <TabsContent value="feedback" className="flex min-h-0 flex-col">
              {feedback.overview}
            </TabsContent>
          </Tabs>
        </aside>
      )}
      <div className="@container/changes flex min-w-0 flex-1 flex-col">
        <ChangesToolbar
          filePanelToggle={
            sidebar !== null && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={filePanelLabel}
                title={filePanelLabel}
                aria-expanded={filePanelOpen}
                aria-controls={filePanelId}
                onClick={() => setFilePanelOpen((open) => !open)}
              >
                <PanelLeft aria-hidden />
              </Button>
            )
          }
          fileCount={changes === "loading" ? "loading" : layout.files.length}
          viewedCount={null}
          display={display}
          onDisplayChange={setDisplay}
          all={
            all === "suggested" && collapsedWhenSuggested.size === layout.files.length
              ? "collapsed"
              : all
          }
          onAllChange={(next) => changeAllInPlace(view.current, showAll, next)}
          tourOrder={null}
          expand={props.wide && { label: "Full width", ...props.wide }}
          agentWork={null}
        />
        <NoteOpenContext value={feedback.editing}>{props.footer}</NoteOpenContext>
        {sidebar !== null && older > 0 && (
          <OlderNotes
            count={older}
            onView={() => {
              setFilePanelOpen(true)
              sidebar.onTabChange("feedback")
            }}
          />
        )}
        {sidebar === null && empty}
        {layout.files.length > 0 && (
          <div
            role="presentation"
            className="flex min-h-0 flex-1 flex-col"
            onKeyDown={feedback.onKeyDown}
          >
            <DiffView
              initialPath={null}
              ref={view}
              files={layout.files}
              summaries={null}
              renderGutterUtility={null}
              display={display}
              opened={opened}
              all={all}
              collapsedWhenSuggested={collapsedWhenSuggested}
              onOpenChange={setFileOpen}
              {...feedback.diffProps}
            />
          </div>
        )}
      </div>
    </div>
  )
}

export function LoadProblem(props: {
  result: AsyncResult.AsyncResult<unknown, BackendError>
  retry: () => void
}) {
  const { result } = props

  return AsyncResult.isFailure(result) && !result.waiting ? (
    <div className="px-6 pt-4">
      <ProblemAlert
        problem={problemOf(result.cause)}
        action={{ label: "Retry", run: props.retry }}
      />
    </div>
  ) : null
}

function OlderNotes(props: { count: number; onView: () => void }) {
  return (
    <div className="border-t px-4 py-2">
      <Alert role="note">
        <History aria-hidden />
        <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="min-w-0 flex-1 basis-48">
            {plural(props.count, "Feedback note")} {props.count === 1 ? "is" : "are"} on an older
            version of these changes, with the code you read kept.
          </span>
          <Button variant="outline" size="sm" onClick={props.onView}>
            View feedback
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  )
}
