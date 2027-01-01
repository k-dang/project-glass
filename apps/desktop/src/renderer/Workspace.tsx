import { RegistryContext, useAtom } from "@effect/atom-react"
import type {
  DiffSide,
  PullRequest,
  PullRequestRef,
  PullRequestWorkspace,
  Revision,
  TourCodeTarget,
} from "@glass/contracts"
import { repositoryKey, shortSha } from "@glass/contracts"
import { cn } from "cn"
import { DateTime } from "effect"
import {
  ChevronRight,
  FileDiff,
  FolderTree,
  MessageCircle,
  PanelLeft,
  Route,
  Sparkles,
  SquarePen,
} from "lucide-react"
import { type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from "react"
import { createPortal, flushSync } from "react-dom"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { FilePanelTabsList, FilePanelTabTrigger } from "./FilePanelTabs"
import type { ActivityRecorder } from "./activity"
import { AgentWork } from "./AgentWork"
import { AgentReviewCard } from "./AgentReviewCard"
import { lineCountsOf } from "./LineCounts"
import { AgentReviewPanel, AgentReviewSidePanel } from "./AgentReviewPanel"
import { SidePanelLayout, SidePanelMain } from "./SidePanel"
import { BackToPullRequests } from "./BackToPullRequests"
import {
  annotationSides,
  type CollapseChoices,
  inHunk,
  layOut,
  pullRequestCacheScope,
  type ShowNote,
} from "./changesView"
import { useRetainDiffCache } from "./diffCache"
import { ChangedFilesTree } from "./ChangedFilesTree"
import {
  ChangedFilesView,
  type Display,
  defaultDisplay,
  useOpenedFiles,
  type ViewHandle,
} from "./ChangedFilesView"
import { ChangesToolbar } from "./ChangesToolbar"
import { useStartThread } from "./threadsArea"
import { CopyMenu } from "./CopyMenu"
import { OutdatedReviewThreads } from "./ReviewThreads"
import { Timeline } from "./Timeline"
import { PullRequestDescription } from "./PullRequestDescription"
import { DraftList, showDraft } from "./Drafts"
import { NotesList } from "./Notes"
import { ProblemAlert } from "./ProblemAlert"
import type { Problem } from "./problems"
import { RepositoryBrowser } from "./RepositoryBrowser"
import { FinishReview } from "./FinishReview"
import { useLivePullRequest } from "./liveStatus"
import { MergePullRequest } from "./MergePullRequest"
import { OpenPullRequestButton } from "./CommandMenu"
import { closedAs, PullRequestStateIcon, ReloadPullRequest, StatusChips } from "./PullRequestStatus"
import { type ChangesOrder, type WorkspaceTab, workspaceViewAtom } from "./reviewsArea"
import { ShortSha } from "./shortSha"
import { ShellTitleSlot, useShellSlotHost } from "./shellSlots"
import type { HotspotFocus } from "./Hotspots"
import type { AskStore } from "./useAsks"
import { type DraftStore, useDraftCount, useDraftsLocked } from "./useDrafts"
import { useFullFiles } from "./useFullFiles"
import type { ReplyStore } from "./useReplies"
import type { Reactions, Resolutions } from "./workspaceFeedback"
import { type ViewedFilesStore, useViewedFiles } from "./useViewedFiles"
import { useActions } from "./actions"
import { useShortcuts } from "./useShortcuts"
import { TourView, type TourViewHandle } from "./TourView"
import { hasOverview, readTour } from "./tourReading"
import { useTour } from "./useTour"
import { useAgentReview } from "./useAgentReview"
import { positionOf } from "./reviewPosition"
import { rememberPlace } from "./savedPlace"
import { type OwnComment, SinceLookedStrip, UnchangedFiles } from "./SinceLookedStrip"
import { useSinceLooked } from "./sinceLooked"
import { TourSidebar, useTourReadyToast } from "./TourSidebar"

const wideWorkspaceQuery = "(min-width: 1024px)"

type FilePanelTab = "tree" | "notes" | "tour"

export function Workspace(props: {
  workspace: PullRequestWorkspace
  activity: ActivityRecorder
  drafts: DraftStore
  asks: AskStore
  replies: ReplyStore
  resolutions: Resolutions
  reactions: Reactions
  viewedFiles: ViewedFilesStore
  reloading: boolean
  onReload: () => void
  onBack: () => void
  onOpen: (pullRequest: PullRequestRef) => void
}) {
  const { revision, files, lineReviewThreads, outdatedReviewThreads, timeline } = props.workspace
  const live = useLivePullRequest(props.workspace)
  const pullRequest = live.pullRequest ?? props.workspace.pullRequest

  const tour = useTour(pullRequest.ref, revision)
  const agentReview = useAgentReview(pullRequest.ref, revision, closedAs(pullRequest))
  const currentReview = agentReview.current

  const lowAttention = new Set(currentReview?.lowAttention.map(({ path }) => path))

  const registry = useContext(RegistryContext)
  const [workspaceView, setView] = useAtom(workspaceViewAtom)
  const { tab, file: currentPath, order: chosenOrder, repositoryFile } = workspaceView

  useEffect(() => {
    rememberPlace(registry, {
      area: "reviews",
      login: props.workspace.viewer.login,
      pullRequest: pullRequest.ref,
      revision,
      position: positionOf(workspaceView),
    })
  }, [registry, props.workspace.viewer.login, pullRequest.ref, revision, workspaceView])

  const [filePanelOpen, setFilePanelOpen] = useState(
    () => window.matchMedia(wideWorkspaceQuery).matches,
  )

  const filePanelId = useId()
  const [display, setDisplay] = useState<Display>(defaultDisplay)
  const [hotspotFocus, setHotspotFocus] = useState<HotspotFocus | null>(null)
  const view = useRef<ViewHandle>(null)
  const tourView = useRef<TourViewHandle>(null)
  const [panelTab, setPanelTab] = useState<FilePanelTab>("tree")
  const [reviewOpen, setReviewOpen] = useState(false)

  const fullFiles = useFullFiles(pullRequest.ref, revision)
  const { activity, drafts, asks, replies, resolutions, reactions } = props
  const draftCount = useDraftCount(drafts)
  const draftsLocked = useDraftsLocked(drafts)
  const viewed = useViewedFiles(props.viewedFiles)
  const [browsed, setBrowsed] = useState(tab === "files")

  useEffect(() => {
    const width = window.matchMedia(wideWorkspaceQuery)
    const followWidth = () => setFilePanelOpen(width.matches)

    width.addEventListener("change", followWidth)

    return () => width.removeEventListener("change", followWidth)
  }, [])

  const cacheScope = pullRequestCacheScope(pullRequest.ref, revision)
  const layout = useMemo(() => layOut(files, cacheScope), [files, cacheScope])
  const since = useSinceLooked(props.workspace, layout)
  const narrowed = workspaceView.sinceLooked ? since.look : null
  const scoped = narrowed ?? { files, layout }
  useRetainDiffCache(layout.files)
  useRetainDiffCache(scoped.layout.files)
  const { saved } = tour

  const reading = useMemo(
    () => (saved === null ? null : readTour(layout.files, saved, revision, currentReview)),
    [layout, saved, revision, currentReview],
  )

  const tourShown = chosenOrder === "tour" && narrowed === null ? reading : null
  const shown = tourShown?.files ?? scoped.layout.files

  const inChanges = tab === "changes"
  const tourInChanges = inChanges && tourShown !== null

  const [fullScreenChosen, setFullScreen] = useState(false)
  const fullScreen = fullScreenChosen && inChanges

  const current = shown.find((entry) => entry.file.path === currentPath)?.file ?? shown[0]?.file

  const viewingPath = inChanges ? (current?.path ?? null) : null

  useEffect(
    () => (viewingPath === null ? undefined : activity.view(viewingPath)),
    [activity, viewingPath],
  )

  const setCurrentPath = (file: string) =>
    setView((previous) => (previous.file === file ? previous : { ...previous, file }))

  const revisionKey = `${pullRequest.id}:${revision.base}...${revision.head}`

  const shownKey = narrowed === null ? revisionKey : `${revisionKey}:since`

  const viewOf = (path: string) =>
    tourView.current === null ? view.current : tourView.current.viewOf(path)

  const { all, showAll, opened, setOpened, setFilesOpen } = useOpenedFiles(viewOf, "suggested")

  const setFileOpen = (path: string, open: boolean) => setFilesOpen([path], open)

  const setViewed = (paths: ReadonlyArray<string>, checked: boolean) => {
    if (props.viewedFiles.snapshot().locked) return

    const pullRequestPaths = paths.filter((path) => since.look?.noLongerChanged.has(path) !== true)

    for (const path of pullRequestPaths) props.viewedFiles.set(path, checked)

    setFilesOpen(pullRequestPaths, !checked)
  }

  const viewedInTree = { store: props.viewedFiles, onChange: setViewed }

  const returnToCurrent = (inTour: boolean) => {
    if (current === undefined) return

    if (inTour) tourView.current?.returnTo(current.path)
    else view.current?.scrollTo({ type: "item", id: current.path, align: "start" })
  }

  const showOrder = (next: ChangesOrder) => {
    flushSync(() => setView((previous) => ({ ...previous, order: next })))
    returnToCurrent(next === "tour" && reading !== null)
  }

  const openChapter = (index: number, behavior: "smooth" | "instant" = "smooth") => {
    const chapter = reading?.chapters[index]

    if (chapter === undefined) return

    if (!tourInChanges) {
      flushSync(() =>
        setView((previous) => ({
          ...previous,
          tab: "changes",
          order: "tour",
          sinceLooked: false,
          file: chapter.paths[0] ?? previous.file,
        })),
      )
    }

    tourView.current?.showChapter(index, behavior)
  }

  const startReading = () => {
    openChapter(0)

    if (reading !== null && hasOverview(reading)) tourView.current?.showOverview()
  }

  useShortcuts([
    ...(inChanges ? [{ key: "f", run: () => setFullScreen(!fullScreen) }] : []),
    ...(fullScreen ? [{ key: "Escape", run: () => setFullScreen(false) }] : []),
    ...(tourInChanges
      ? [
          {
            key: "]",
            run: () => openChapter((tourView.current?.currentChapter() ?? 0) + 1, "instant"),
          },
          {
            key: "[",
            run: () => {
              const inView = tourView.current?.currentChapter() ?? 0

              if (inView === 0 && reading !== null && hasOverview(reading))
                tourView.current?.showOverview()
              else openChapter(inView - 1, "instant")
            },
          },
        ]
      : []),
  ])

  useTourReadyToast(tour.latest, reading, startReading)

  const showSinceLooked = (sinceLooked: boolean) =>
    flushSync(() =>
      setView((previous) => ({ ...previous, tab: "changes", order: "path", sinceLooked })),
    )

  const openInChanges = (
    path: string,
    order: ChangesOrder = chosenOrder,
    sinceLooked = narrowed !== null && narrowed.layout.tree.paths.includes(path),
  ) =>
    flushSync(() => {
      setView((previous) => ({ ...previous, tab: "changes", order, file: path, sinceLooked }))
      setOpened((paths) => (paths.get(path) === true ? paths : new Map(paths).set(path, true)))
    })

  const showFile = (path: string, behavior: "instant" | "smooth" = "smooth") => {
    openInChanges(path)

    if (tourShown !== null) tourView.current?.showFile(path, behavior)
    else view.current?.scrollTo({ type: "item", id: path, align: "start", behavior })
  }

  const showPlace = (place: TourCodeTarget, order: ChangesOrder = chosenOrder) => {
    const diff = narrowed?.layout.diffOf(place.path) ?? null

    openInChanges(
      place.path,
      order,
      order === "path" &&
        diff !== null &&
        narrowed?.isPullRequestLine(place.path, place.side, place.startLine) === true &&
        inHunk(diff, place.side, place.startLine),
    )

    if (order === "tour" && reading !== null) {
      tourView.current?.showRange(place)

      return
    }

    const side = annotationSides[place.side]

    view.current?.setSelectedLines({
      id: place.path,
      range: { start: place.startLine, end: place.endLine, side },
    })
    view.current?.scrollTo({
      type: "line",
      id: place.path,
      lineNumber: place.startLine,
      side,
      align: "center",
      behavior: "smooth-auto",
    })
  }

  const showLine = (path: string, side: DiffSide, line: number) =>
    showPlace({ path, side, startLine: line, endLine: line })

  const showOwnComment = (comment: OwnComment) => {
    if ("line" in comment) showLine(comment.path, comment.side, comment.line)
    else showTab("overview")
  }

  const show: ShowNote = { file: showFile, line: showLine }

  const showInReview = (rank: number) => {
    setHotspotFocus({ rank })
    setReviewOpen(true)
  }

  const changeAll = (next: CollapseChoices["all"]) => {
    showAll(next)

    if (next === "collapsed") returnToCurrent(tourShown !== null)
  }

  const showTab = (next: WorkspaceTab) => {
    flushSync(() => {
      setView((previous) => ({ ...previous, tab: next }))

      if (next === "files") setBrowsed(true)
    })

    if (next === "changes") returnToCurrent(tourShown !== null)
  }

  const layoutKnown = tour.known && agentReview.known

  const agentWork = (
    <AgentWork
      tour={tour}
      reading={reading}
      review={agentReview}
      onReadTour={startReading}
      onReadReview={() => setReviewOpen(true)}
    />
  )

  const startThread = useStartThread()

  useActions([
    {
      id: "thread-about-pr",
      title: "New Thread about this PR",
      group: "Pull request",
      icon: SquarePen,
      run: () => startThread(pullRequest.url, repositoryKey(pullRequest.ref)),
    },
    agentReview.review !== null && {
      id: "agent-review",
      title: reviewOpen ? "Close the Agent review" : "Open the Agent review",
      group: "Pull request",
      icon: Sparkles,
      shortcut: { key: "d", mod: true, allowInEditable: true },
      run: () => setReviewOpen((open) => !open),
    },
  ])

  const { additions, deletions } = lineCountsOf(scoped.files)
  const filePanelLabel = filePanelOpen ? "Hide file panel" : "Show file panel"
  const noteCount = lineReviewThreads.length + draftCount

  const filePanelToggle = (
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

  return (
    <Tabs
      value={tab}
      onValueChange={showTab}
      className={cn("min-h-0 flex-1 gap-0", fullScreen && "fixed inset-0 z-40 bg-background")}
    >
      <CopyMenu pullRequest={pullRequest} />
      {fullScreen ? (
        <div className="title-strip shrink-0 border-b" aria-hidden />
      ) : (
        <PullRequestHeader
          pullRequest={pullRequest}
          revision={revision}
          reloading={props.reloading}
          changedOnGitHub={live.changed}
          busy={draftsLocked}
          onReload={props.onReload}
          onBack={props.onBack}
          open={
            <>
              {agentWork}
              <OpenPullRequestButton />
            </>
          }
          review={
            <FinishReview
              key={`review-${pullRequest.id}`}
              store={drafts}
              viewerIsAuthor={pullRequest.viewerIsAuthor}
              onReload={props.onReload}
            />
          }
          tabs={
            <TabsList
              variant="line"
              aria-label="PR workspace"
              className="shrink-0 justify-start gap-0 p-0 group-data-horizontal/tabs:h-9 lg:gap-2"
            >
              <WorkspaceTabTrigger value="overview" label="Overview" />
              <WorkspaceTabTrigger value="changes" label="Changes" />
              <WorkspaceTabTrigger value="files" label="Repository" />
            </TabsList>
          }
        />
      )}
      <ProblemBanner problem={fullFiles.problem} />
      <ViewedFilesProblem store={props.viewedFiles} onReload={props.onReload} />
      {since.state !== null && tab !== "files" && (
        <SinceLookedStrip
          state={since.state}
          look={since.look}
          narrowed={narrowed !== null}
          inChanges={inChanges}
          workspace={props.workspace}
          resolutions={resolutions}
          onNarrow={showSinceLooked}
          onShowComment={showOwnComment}
          onRetry={since.retry}
        />
      )}
      {layoutKnown && (
        <div className="flex min-h-0 flex-1">
          <aside
            id={filePanelId}
            className={cn(
              "flex w-80 shrink-0 flex-col border-r",
              (!filePanelOpen || tab === "files" || tourInChanges) && "hidden",
            )}
          >
            <Tabs value={panelTab} onValueChange={setPanelTab} className="min-h-0 flex-1 gap-0">
              <FilePanelTabsList>
                <FilePanelTabTrigger value="tree" icon={FolderTree}>
                  Tree
                </FilePanelTabTrigger>
                <FilePanelTabTrigger value="notes" icon={MessageCircle}>
                  Notes
                  {noteCount > 0 && (
                    <span className="text-xs text-muted-foreground tabular-nums">{noteCount}</span>
                  )}
                </FilePanelTabTrigger>
                <FilePanelTabTrigger value="tour" icon={Route}>
                  Tour
                </FilePanelTabTrigger>
              </FilePanelTabsList>
              <TabsContent value="tree" keepMounted className="flex min-h-0 flex-col">
                {files.length === 0 ? (
                  <p className="px-4 py-6 text-sm text-muted-foreground">No files changed.</p>
                ) : (
                  <ChangedFilesTree
                    key={shownKey}
                    layout={scoped.layout}
                    onSelect={showFile}
                    viewedFiles={viewedInTree}
                  />
                )}
                {narrowed !== null && (
                  <UnchangedFiles
                    look={narrowed}
                    viewed={viewed.viewed}
                    onShowFull={() => showSinceLooked(false)}
                  />
                )}
              </TabsContent>
              <TabsContent value="notes" className="flex min-h-0 flex-col">
                <NotesList
                  paths={layout.tree.paths}
                  reviewThreads={lineReviewThreads}
                  drafts={drafts}
                  show={show}
                />
              </TabsContent>
              <TabsContent value="tour" className="flex min-h-0 flex-col">
                <TourSidebar
                  tour={tour}
                  reading={reading}
                  viewedFiles={props.viewedFiles}
                  onShowChapter={openChapter}
                  onStartReading={startReading}
                />
              </TabsContent>
            </Tabs>
            <details open className="group/stats mx-3 shrink-0 border-t pb-2">
              <summary className="flex cursor-pointer list-none items-center gap-2 py-3 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight aria-hidden className="size-3 group-open/stats:rotate-90" />
                <FileDiff aria-hidden className="size-3.5" />
                {narrowed === null ? "Diff stats" : "Diff stats since you looked"}
              </summary>
              <table className="w-full text-xs" aria-label="Diff stats for this Revision">
                <tbody>
                  <tr className="border-t">
                    <th scope="row" className="py-1.5 text-left font-normal text-muted-foreground">
                      Files
                    </th>
                    <td className="text-right font-mono tabular-nums">
                      {scoped.files.length.toLocaleString()}
                    </td>
                  </tr>
                  <tr className="border-t">
                    <th scope="row" className="py-1.5 text-left font-normal text-muted-foreground">
                      Additions
                    </th>
                    <td className="text-right font-mono text-added tabular-nums">
                      {additions.toLocaleString()}
                    </td>
                  </tr>
                  <tr className="border-t">
                    <th scope="row" className="py-1.5 text-left font-normal text-muted-foreground">
                      Deletions
                    </th>
                    <td className="text-right font-mono text-deleted tabular-nums">
                      {deletions.toLocaleString()}
                    </td>
                  </tr>
                </tbody>
              </table>
            </details>
          </aside>
          <SidePanelLayout label="Side panel layout">
            <SidePanelMain>
              <TabsContent value="overview" keepMounted className="flex min-h-0 min-w-0 flex-col">
                <div className="flex items-center gap-1 px-6 py-2 text-sm text-muted-foreground">
                  {filePanelToggle}
                  <span>PR overview</span>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
                  <div className="flex flex-col gap-8 px-6 py-8">
                    <AgentReviewCard
                      controls={agentReview}
                      onRead={() => setReviewOpen(true)}
                      onReadHotspot={showInReview}
                    />
                    <Description pullRequest={pullRequest} reactions={reactions} />
                    <DraftList store={drafts} onShow={(draft) => showDraft(show, draft)} />
                    <Timeline items={timeline} reactions={reactions} />
                    <OutdatedReviewThreads
                      reviewThreads={outdatedReviewThreads}
                      replies={replies}
                      resolutions={resolutions}
                      reactions={reactions}
                    />
                  </div>
                </div>
              </TabsContent>
              <TabsContent value="changes" className="@container/changes flex min-w-0 flex-col">
                <ChangesToolbar
                  filePanelToggle={tourInChanges ? null : filePanelToggle}
                  fileCount={scoped.files.length}
                  viewedCount={
                    narrowed === null
                      ? viewed.viewed.size
                      : narrowed.files.filter(({ path }) => viewed.viewed.has(path)).length
                  }
                  display={display}
                  onDisplayChange={setDisplay}
                  all={all}
                  onAllChange={changeAll}
                  tourOrder={
                    reading === null || narrowed !== null
                      ? null
                      : { current: chosenOrder, onChange: showOrder }
                  }
                  expand={{ label: "Full screen", on: fullScreen, onChange: setFullScreen }}
                  agentWork={fullScreen && agentWork}
                />
                {tourShown !== null ? (
                  <TourView
                    key={`${revisionKey}:${DateTime.formatIso(tourShown.writtenAt)}`}
                    initialPath={currentPath}
                    ref={tourView}
                    reading={tourShown}
                    onShowInReview={showInReview}
                    lowAttention={lowAttention}
                    reviewThreads={lineReviewThreads}
                    drafts={drafts}
                    asks={asks}
                    replies={replies}
                    resolutions={resolutions}
                    reactions={reactions}
                    onReload={props.onReload}
                    viewedFiles={props.viewedFiles}
                    onViewedChange={setViewed}
                    display={display}
                    loadDiffFiles={fullFiles.loadDiffFiles}
                    opened={opened}
                    all={all}
                    onOpenChange={setFileOpen}
                    onCurrentPathChange={setCurrentPath}
                  />
                ) : (
                  files.length > 0 && (
                    <ChangedFilesView
                      key={shownKey}
                      initialPath={currentPath}
                      ref={view}
                      files={shown}
                      reviewThreads={lineReviewThreads}
                      drafts={drafts}
                      asks={asks}
                      replies={replies}
                      resolutions={resolutions}
                      reactions={reactions}
                      onReload={props.onReload}
                      viewedFiles={props.viewedFiles}
                      onViewedChange={setViewed}
                      display={display}
                      loadDiffFiles={(fileDiff) =>
                        narrowed === null || narrowed.unclear.has(fileDiff.name)
                          ? fullFiles.loadDiffFiles(fileDiff)
                          : fullFiles.loadSinceLooked(fileDiff)
                      }
                      since={since.look && { look: since.look, narrowed: narrowed !== null }}
                      opened={opened}
                      all={all}
                      onOpenChange={setFileOpen}
                      onCurrentPathChange={setCurrentPath}
                      summaries={null}
                      lowAttention={lowAttention}
                    />
                  )
                )}
              </TabsContent>
              <TabsContent value="files" keepMounted className="flex min-w-0">
                {browsed && (
                  <RepositoryBrowser
                    key={revisionKey}
                    pullRequest={pullRequest.ref}
                    revision={revision}
                    changedFiles={files}
                    path={repositoryFile}
                    onSelect={(path) =>
                      setView((previous) => ({ ...previous, repositoryFile: path }))
                    }
                  />
                )}
              </TabsContent>
            </SidePanelMain>
            {reviewOpen && agentReview.review !== null && (
              <AgentReviewSidePanel onClose={() => setReviewOpen(false)}>
                <AgentReviewPanel
                  review={agentReview.review}
                  controls={agentReview}
                  drafts={drafts}
                  show={show}
                  hotspotLinks={{
                    onShowPlace: (place) => showPlace(place),
                    chapterOf: (rank) =>
                      reading?.hotspots?.find((entry) => entry.rank === rank)?.chapter ?? null,
                    onShowInTour: (place) => showPlace(place, "tour"),
                    focus: hotspotFocus,
                  }}
                />
              </AgentReviewSidePanel>
            )}
          </SidePanelLayout>
        </div>
      )}
    </Tabs>
  )
}

function WorkspaceTabTrigger(props: { value: WorkspaceTab; label: string }) {
  return (
    <TabsTrigger
      value={props.value}
      className="h-full flex-none rounded-none px-1.5 transition-none after:transition-none group-data-horizontal/tabs:after:-bottom-px lg:px-2"
    >
      {props.label}
    </TabsTrigger>
  )
}

function ProblemBanner(props: { problem: Problem | null }) {
  if (props.problem === null) return null

  return (
    <div className="border-b px-6 py-3">
      <ProblemAlert problem={props.problem} />
    </div>
  )
}

function ViewedFilesProblem(props: { store: ViewedFilesStore; onReload: () => void }) {
  const { failures, locked } = useViewedFiles(props.store)
  const first = failures.entries().next().value

  if (first === undefined) return null

  const [path, { problem }] = first

  return (
    <div className="border-b px-6 py-3">
      <p className="mb-2 text-sm">Couldn't save Viewed for {path}.</p>
      <ProblemAlert
        problem={problem}
        action={
          locked
            ? undefined
            : problem.fixedByReload
              ? { label: "Reload", run: props.onReload }
              : { label: "Try again", run: () => props.store.retry(path) }
        }
      />
    </div>
  )
}

function PullRequestHeader(props: {
  pullRequest: PullRequest
  revision: Revision
  reloading: boolean
  changedOnGitHub: boolean
  busy: boolean
  onReload: () => void
  onBack: () => void
  open: ReactNode
  review: ReactNode
  tabs: ReactNode
}) {
  const { pullRequest, revision } = props
  const { owner, repo, number } = pullRequest.ref
  const titleSlot = useShellSlotHost(ShellTitleSlot)

  return (
    <header className="flex flex-col border-b px-4">
      {createPortal(
        <div className="flex min-w-0 items-baseline px-2 text-sm font-semibold xl:hidden">
          <span className="truncate">
            {owner}/{repo}
          </span>
          <span className="shrink-0">#{number}</span>
          <span className="ml-2 shrink-0 text-xs font-normal text-muted-foreground">
            · Head {shortSha(revision.head)}
          </span>
        </div>,
        titleSlot,
      )}
      <div className="flex h-11 items-center gap-2">
        <BackToPullRequests onBack={props.onBack} disabled={props.busy} iconOnly />
        <PullRequestStateIcon pullRequest={pullRequest} />
        <h1 className="flex min-w-0 items-baseline gap-1 text-base font-semibold tracking-tight">
          <span className="truncate" title={pullRequest.title}>
            {pullRequest.title}
          </span>{" "}
          <span className="shrink-0 font-normal text-muted-foreground max-xl:sr-only">
            #{number}
          </span>
        </h1>
        <span className="hidden min-w-0 shrink-[2] truncate text-sm text-muted-foreground xl:inline">
          {owner}/{repo} by{" "}
          <span className="font-medium text-foreground">{pullRequest.author}</span>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
          {props.open}
          <ReloadPullRequest
            changed={props.changedOnGitHub}
            reloading={props.reloading}
            disabled={props.busy}
            onReload={props.onReload}
          />
          <MergePullRequest
            key={`merge-${pullRequest.id}`}
            pullRequest={pullRequest}
            revision={revision}
            onReload={props.onReload}
          />
          {props.review}
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1 lg:flex-nowrap lg:gap-x-4">
        {props.tabs}
        <div className="ml-auto flex min-h-9 min-w-0 items-center gap-2 text-sm text-muted-foreground">
          <span className="hidden min-w-0 items-center gap-1 lg:flex">
            <Branch name={pullRequest.baseBranch} />
            <span aria-label="from">←</span>
            <Branch name={pullRequest.headBranch} />
            <span className="ml-1 hidden shrink-0 xl:inline">
              Head <ShortSha sha={revision.head} />
            </span>
          </span>
          <span className="flex flex-wrap items-center justify-end gap-1">
            <StatusChips pullRequest={pullRequest} />
          </span>
        </div>
      </div>
    </header>
  )
}

function Branch(props: { name: string }) {
  return (
    <code
      title={props.name}
      className="min-w-0 truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground"
    >
      {props.name}
    </code>
  )
}

function Description(props: { pullRequest: PullRequest; reactions: Reactions }) {
  return (
    <Card render={<section />}>
      <CardContent>
        <PullRequestDescription pullRequest={props.pullRequest} reactions={props.reactions} />
      </CardContent>
    </Card>
  )
}
