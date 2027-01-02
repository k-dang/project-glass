import { RegistryContext, useAtomValue } from "@effect/atom-react"
import type { PullRequest, PullRequestRef, PullRequestWorkspace } from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { FileDiff, Maximize2 } from "lucide-react"
import { type RefObject, useContext, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { TooltipHint } from "@/components/ui/tooltip"
import {
  changeAllInPlace,
  defaultDisplay,
  DiffView,
  useOpenedFiles,
  type ViewHandle,
} from "./ChangedFilesView"
import {
  type CollapseChoices,
  layOut,
  noneCollapsedWhenSuggested,
  pullRequestCacheScope,
} from "./changesView"
import { CollapseAllButton } from "./ChangesToolbar"
import { useRetainDiffCache } from "./diffCache"
import { EditableDescription } from "./EditableDescription"
import { MergePullRequest } from "./MergePullRequest"
import { PullRequestFeedback } from "./PullRequestFeedback"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem } from "./problems"
import { LineCounts, lineCountsOf } from "./LineCounts"
import { useLivePullRequest } from "./liveStatus"
import { useNoteState } from "./finishedPullRequests"
import { plural } from "./plural"
import {
  PullRequestStateIcon,
  pullRequestStateTone,
  ReloadPullRequest,
  StatusChips,
} from "./PullRequestStatus"
import { currentWorkspaceAtom, preloadAtom, reloadPreloaded } from "./reviewsArea"
import { useFullFiles } from "./useFullFiles"
import type { WorkspaceFeedback } from "./workspaceFeedback"

export function PullRequestPane(props: { pullRequest: PullRequestRef; canWrite: boolean }) {
  const { owner, repo, number } = props.pullRequest
  const result = useAtomValue(preloadAtom(props.pullRequest))
  const current = useAtomValue(currentWorkspaceAtom(props.pullRequest))
  const registry = useContext(RegistryContext)
  const reload = () => void reloadPreloaded(registry, props.pullRequest)
  const navigate = useNavigate()
  const problem = settledProblem(result)
  const preloaded = Option.getOrNull(AsyncResult.value(result))
  const loaded = preloaded === null ? null : (current ?? preloaded)
  const { pullRequest, status, changed } = useLivePullRequest(loaded?.workspace ?? null)

  useNoteState(props.pullRequest, pullRequest?.state === "merged", status)

  return (
    <>
      <header className="flex shrink-0 flex-col gap-1 border-b px-5 pt-2.5 pb-3 text-sm">
        <div className="flex h-7 min-w-0 items-center gap-1">
          <h2 className="mr-auto flex min-w-0 items-center gap-1.5 font-semibold">
            {pullRequest === null ? (
              <span className="truncate font-normal text-muted-foreground">
                {owner}/{repo} #{number}
              </span>
            ) : (
              <>
                <TooltipHint content={`${owner}/${repo} on GitHub`}>
                  <a
                    href={pullRequest.url}
                    target="_blank"
                    rel="noreferrer"
                    className={cn("shrink-0 hover:underline", pullRequestStateTone(pullRequest))}
                  >
                    #{number}
                  </a>
                </TooltipHint>
                <span className="truncate" title={pullRequest.title}>
                  {pullRequest.title}
                </span>
              </>
            )}
          </h2>
          <ReloadPullRequest
            changed={changed}
            reloading={result.waiting}
            disabled={result.waiting}
            onReload={reload}
          />
          <Button
            title="Open review"
            variant="ghost"
            size="icon-sm"
            aria-label="Open review"
            onClick={() =>
              void navigate({ to: "/reviews/$owner/$repo/$number", params: props.pullRequest })
            }
          >
            <Maximize2 aria-hidden />
          </Button>
          {loaded !== null && pullRequest !== null && (
            <MergePullRequest
              key={pullRequest.id}
              pullRequest={pullRequest}
              size="sm"
              revision={loaded.workspace.revision}
              onReload={reload}
            />
          )}
        </div>
        {loaded !== null && pullRequest !== null && (
          <PullRequestDetails pullRequest={pullRequest} files={loaded.workspace.files} />
        )}
      </header>
      {loaded !== null && pullRequest !== null ? (
        <LoadedPullRequest
          workspace={loaded.workspace}
          feedback={loaded.feedback}
          pullRequest={pullRequest}
          canWrite={props.canWrite}
          onReload={reload}
        />
      ) : problem !== null ? (
        <div className="px-5 py-4">
          <ProblemAlert problem={problem} action={{ label: "Try again", run: reload }} />
        </div>
      ) : (
        <output
          aria-label="Loading pull request"
          aria-busy
          className="flex flex-col gap-3 px-5 py-4"
        >
          <Skeleton className="h-5 w-3/5" />
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="h-16 w-full" />
        </output>
      )}
    </>
  )
}

function PullRequestDetails(props: {
  pullRequest: PullRequest
  files: PullRequestWorkspace["files"]
}) {
  const { pullRequest, files } = props
  const branches = `${pullRequest.baseBranch} ← ${pullRequest.headBranch}`

  return (
    <div className="flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
      <span className="flex min-w-0 items-center gap-1.5">
        <PullRequestStateIcon pullRequest={pullRequest} className="size-4" />
        <span className="max-w-1/2 shrink-0 truncate" title={pullRequest.author}>
          {pullRequest.author}
        </span>
        <span aria-hidden>·</span>
        <span className="min-w-0 truncate font-mono" title={branches}>
          {branches}
        </span>
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-2 tabular-nums">
        <FileDiff aria-hidden className="size-3.5" />
        {plural(files.length, "file")}
        <LineCounts {...lineCountsOf(files)} />
      </span>
    </div>
  )
}

function LoadedPullRequest(props: {
  workspace: PullRequestWorkspace
  feedback: WorkspaceFeedback
  pullRequest: PullRequest
  canWrite: boolean
  onReload: () => void
}) {
  const { pullRequest } = props
  const [tab, setTab] = useState<"summary" | "code">("summary")
  const view = useRef<ViewHandle<undefined>>(null)
  const { all, showAll, opened, setFilesOpen } = useOpenedFiles(() => view.current, "expanded")

  return (
    <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0">
      <div className="flex shrink-0 items-center gap-1 border-b px-5 py-2">
        <TabsList aria-label="Pull request">
          <TabsTrigger value="summary">Summary</TabsTrigger>
          <TabsTrigger value="code">Code</TabsTrigger>
        </TabsList>
        {tab === "code" && props.workspace.files.length > 0 && (
          <CollapseAllButton
            all={all}
            onAllChange={(next) => changeAllInPlace(view.current, showAll, next)}
          />
        )}
        <span
          data-merging={pullRequest.mergeUnderWay === null ? undefined : true}
          className="group/statuses @container -mr-1 flex min-w-0 flex-1 items-center justify-end gap-0.5"
        >
          <StatusChips pullRequest={pullRequest} look="inline" onReload={props.onReload} />
        </span>
      </div>
      <TabsContent
        value="summary"
        data-pr-pane
        className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4"
      >
        <EditableDescription
          key={pullRequest.id}
          workspace={props.workspace}
          pullRequest={pullRequest}
          reactions={props.feedback.reactions}
          onReload={props.onReload}
        />
        <PullRequestFeedback
          workspace={props.workspace}
          feedback={props.feedback}
          canWrite={props.canWrite}
        />
      </TabsContent>
      <TabsContent value="code" className="flex min-h-0 min-w-0 flex-col">
        <PaneChanges
          workspace={props.workspace}
          view={view}
          all={all}
          opened={opened}
          onOpenChange={(path, open) => setFilesOpen([path], open)}
        />
      </TabsContent>
    </Tabs>
  )
}

function PaneChanges(props: {
  workspace: PullRequestWorkspace
  view: RefObject<ViewHandle<undefined> | null>
  all: CollapseChoices["all"]
  opened: CollapseChoices["opened"]
  onOpenChange: (path: string, open: boolean) => void
}) {
  const { pullRequest, revision } = props.workspace
  const cacheScope = pullRequestCacheScope(pullRequest.ref, revision)

  const { files } = useMemo(
    () => layOut(props.workspace.files, cacheScope),
    [props.workspace.files, cacheScope],
  )

  useRetainDiffCache(files)
  const fullFiles = useFullFiles(pullRequest.ref, revision, null)

  if (files.length === 0)
    return <p className="px-5 py-4 text-sm text-muted-foreground">No files changed.</p>

  return (
    <>
      {fullFiles.problem !== null && (
        <div className="border-b px-5 py-3">
          <ProblemAlert problem={fullFiles.problem} />
        </div>
      )}
      <DiffView
        ref={props.view}
        initialPath={null}
        files={files}
        display={defaultDisplay}
        opened={props.opened}
        all={props.all}
        collapsedWhenSuggested={noneCollapsedWhenSuggested}
        onOpenChange={props.onOpenChange}
        summaries={null}
        renderGutterUtility={null}
        loadDiffFiles={fullFiles.loadDiffFiles}
      />
    </>
  )
}
