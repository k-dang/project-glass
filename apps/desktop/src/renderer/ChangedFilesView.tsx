import type { DiffSide, LineReviewThread } from "@glass/contracts"
import type {
  CodeViewItem,
  CodeViewLineSelection,
  DiffIndicators,
  DiffLineAnnotation,
  FileDiffContentsLoader,
  SelectedLineRange,
} from "@pierre/diffs"
import { CodeView, type CodeViewHandle, type CodeViewReactOptions } from "@pierre/diffs/react"
import { ChevronDown, ChevronRight, Plus } from "lucide-react"
import { flushSync } from "react-dom"
import {
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { lineOptions, stickyHeaderClassName } from "./codeCard"
import { ReviewThread } from "./ReviewThreads"
import { LineAsk } from "./Asks"
import { LineDraft } from "./Drafts"
import {
  type CollapseChoices,
  inHunk,
  itemAt,
  type LineNote,
  type LineNotes,
  lineNoteAnnotations,
  type ParsedFile,
  sideOf,
  toItems,
} from "./changesView"
import { LowAttentionMark } from "./Hotspots"
import { SinceLookedMark } from "./SinceLookedStrip"
import type { SinceLook } from "./sinceLooked"
import { LineCounts } from "./LineCounts"
import { TourText } from "./TourText"
import { cn } from "cn"
import { type AskStore, useLineAskPlaces } from "./useAsks"
import { type DraftStore, useLineDraftPlaces } from "./useDrafts"
import type { ReplyStore } from "./useReplies"
import type { Reactions, Resolutions } from "./workspaceFeedback"
import { type ViewedFilesStore, useViewedFiles } from "./useViewedFiles"

export interface Display {
  readonly diffStyle: "unified" | "split"
  readonly wrap: boolean
  readonly lineNumbers: boolean
  readonly backgrounds: boolean
  readonly indicators: DiffIndicators
}

export const defaultDisplay: Display = {
  diffStyle: "unified",
  wrap: true,
  lineNumbers: true,
  backgrounds: true,
  indicators: "bars",
}

interface HoveredLine {
  readonly lineNumber: number
  readonly side?: DiffLineAnnotation<LineNote>["side"]
}

export type ViewHandle<M = LineNote> = CodeViewHandle<M, undefined>

export function useOpenedFiles<M>(
  viewOf: (path: string) => ViewHandle<M> | null,
  initialAll: CollapseChoices["all"],
) {
  const [all, setAll] = useState(initialAll)
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map())

  const setFilesOpen = (paths: ReadonlyArray<string>, open: boolean) => {
    const above = open
      ? undefined
      : paths.find((path) => {
          const viewer = viewOf(path)?.getInstance()
          const top = viewer?.getTopForItem(path)

          return viewer !== undefined && top !== undefined && top < viewer.getScrollTop()
        })

    flushSync(() =>
      setOpened((previous) => {
        const next = new Map(previous)

        for (const path of paths) next.set(path, open)

        return next
      }),
    )

    if (above !== undefined) viewOf(above)?.scrollTo({ type: "item", id: above, align: "start" })
  }

  const showAll = (next: CollapseChoices["all"]) =>
    flushSync(() => {
      setAll(next)
      setOpened(new Map())
    })

  return { all, showAll, opened, setOpened, setFilesOpen }
}

export const changeAllInPlace = <M,>(
  view: ViewHandle<M> | null,
  showAll: (all: CollapseChoices["all"]) => void,
  next: CollapseChoices["all"],
) => {
  const viewer = view?.getInstance()

  const current =
    viewer &&
    itemAt(viewer.getRenderedItems(), viewer.getScrollTop() + 1, (id) => viewer.getTopForItem(id))

  showAll(next)

  if (next === "collapsed" && current !== undefined)
    view?.scrollTo({ type: "item", id: current.id, align: "start" })
}

const hideHeaderCounts = "[data-additions-count], [data-deletions-count] { display: none; }"

const noAnnotations = () => []

export interface DiffViewProps<M> {
  initialPath: string | null
  files: ReadonlyArray<ParsedFile>
  annotationsFor?: (path: string) => Array<DiffLineAnnotation<M>>
  display: Display
  loadDiffFiles?: FileDiffContentsLoader
  opened: CollapseChoices["opened"]
  all: CollapseChoices["all"]
  collapsedWhenSuggested: CollapseChoices["collapsedWhenSuggested"]
  onOpenChange: (path: string, open: boolean) => void
  onCurrentPathChange?: (path: string) => void
  summaries: ReadonlyMap<string, string> | null
  searchGroup?: CodeViewReactOptions<M, undefined>["searchGroup"]
  renderAnnotation?: (annotation: DiffLineAnnotation<M>) => ReactNode
  renderGutterUtility:
    | ((getHoveredLine: () => HoveredLine | undefined, item: CodeViewItem<M>) => ReactNode)
    | null
  onGutterUtilityClick?: (path: string, range: SelectedLineRange) => void
  onLineSelectionEnd?: (path: string, range: SelectedLineRange) => void
  selectedLines?: CodeViewLineSelection | null
  onSelectedLinesChange?: (selection: CodeViewLineSelection | null) => void
  renderFileActions?: (path: string) => ReactNode
  ref: RefObject<ViewHandle<M> | null>
}

export function DiffView<M>(props: DiffViewProps<M>) {
  const { files, opened, onOpenChange, summaries, onCurrentPathChange, ref, display } = props
  const { renderFileActions, annotationsFor = noAnnotations } = props
  const { onGutterUtilityClick, onLineSelectionEnd } = props
  const parsed = new Map(files.map((entry) => [entry.file.path, entry]))
  const [initialPath] = useState(props.initialPath)
  const ready = useRef(false)
  const primedHighlights = useRef(new Set<string>())
  const walkedHighlights = useRef(new Set<string>())

  useLayoutEffect(() => {
    if (initialPath !== null) {
      ref.current?.scrollTo({ type: "item", id: initialPath, align: "start", behavior: "instant" })
    }

    ready.current = true
  }, [initialPath, ref])

  const inTour = summaries !== null

  const leads = useMemo(
    () =>
      new Map(
        files.flatMap(({ file }) => (summaries?.has(file.path) ? [[file.path, 48] as const] : [])),
      ),
    [files, summaries],
  )

  const items = toItems(
    files,
    annotationsFor,
    { opened, all: props.all, collapsedWhenSuggested: props.collapsedWhenSuggested },
    leads,
  )

  const lines = lineOptions(display.wrap)

  const options: CodeViewReactOptions<M, undefined> = {
    ...lines,
    unsafeCSS: `${lines.unsafeCSS ?? ""} ${hideHeaderCounts}`,
    diffStyle: display.diffStyle,
    disableLineNumbers: !display.lineNumbers,
    disableBackground: !display.backgrounds,
    diffIndicators: display.indicators,
    lineHoverHighlight: "number",
    layout: { paddingTop: 0, paddingBottom: 0, gap: inTour ? 12 : 1 },
    hunkSeparators: "line-info-basic",
    enableGutterUtility: props.renderGutterUtility !== null || onGutterUtilityClick !== undefined,
    enableLineSelection: true,
    onPostRender: (_node, _instance, phase, context) => {
      if (context.type !== "diff") return

      const sourceKey = context.item.fileDiff?.cacheKey ?? context.item.id

      if (phase === "unmount" || context.item.collapsed) {
        walkedHighlights.current.delete(sourceKey)

        return
      }

      const viewer = ref.current?.getInstance()

      if (viewer === undefined) return

      if (phase === "update" && walkedHighlights.current.has(sourceKey)) return

      const bottom =
        context.top + context.height + (viewer.getContainerElement()?.clientHeight ?? 0)

      for (let index = context.index + 1; index < files.length; index++) {
        const next = files[index]

        if (next === undefined) break

        const top = viewer.getTopForItem(next.file.path)

        if (top === undefined || top >= bottom) break

        if (next.placeholder !== null || viewer.getItem(next.file.path)?.collapsed === true)
          continue

        const key = next.fileDiff.cacheKey ?? next.file.path

        if (primedHighlights.current.has(key)) continue

        primedHighlights.current.add(key)
        void context.instance.primeHighlightCache(next.fileDiff)
      }

      walkedHighlights.current.add(sourceKey)
    },
  }

  if (props.loadDiffFiles !== undefined) options.loadDiffFiles = props.loadDiffFiles

  if (props.searchGroup !== undefined) options.searchGroup = props.searchGroup

  if (onGutterUtilityClick !== undefined)
    options.onGutterUtilityClick = (range, context) => onGutterUtilityClick(context.item.id, range)

  if (onLineSelectionEnd !== undefined)
    options.onLineSelectionEnd = (range, context) => {
      if (range !== null) onLineSelectionEnd(context.item.id, range)
    }

  const renderHeaderPrefix = (item: CodeViewItem<M>) => {
    const entry = parsed.get(item.id)

    if (entry === undefined) return null

    if (entry.placeholder !== null) return <span className="block size-6" aria-hidden />

    const collapsed = item.collapsed ?? false
    const Chevron = collapsed ? ChevronRight : ChevronDown

    return (
      <Button
        variant="ghost"
        size="icon-xs"
        onClick={() => onOpenChange(item.id, collapsed)}
        aria-label={collapsed ? `Show ${item.id}` : `Hide ${item.id}`}
        aria-expanded={!collapsed}
        className="text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted aria-expanded:hover:text-foreground"
      >
        <Chevron className="size-4" aria-hidden />
      </Button>
    )
  }

  const renderHeaderMetadata = (item: CodeViewItem<M>) => {
    const entry = parsed.get(item.id)

    if (entry === undefined) return null

    return (
      <span className="flex items-center gap-[1ch]">
        {entry.placeholder !== null && (
          <span
            className="truncate text-muted-foreground @max-md/diff:max-w-24"
            title={entry.placeholder}
          >
            {entry.placeholder}
          </span>
        )}
        <LineCounts additions={entry.file.additions} deletions={entry.file.deletions} />
        {renderFileActions?.(item.id)}
      </span>
    )
  }

  const renderItemLead = (item: CodeViewItem<M>) => {
    const summary = summaries?.get(item.id)

    return summary === undefined ? null : (
      <p className="m-0 bg-[color-mix(in_oklch,var(--muted)_35%,var(--background))] px-0.5 pb-3 text-sm leading-[1.7] text-muted-foreground wrap-anywhere">
        <TourText text={summary} />
      </p>
    )
  }

  const onScroll = (
    scrollTop: number,
    viewer: { getTopForItem: (id: string) => number | undefined; getHeight: () => number },
  ) => {
    if (!ready.current || items.length === 0) return

    const offset = scrollTop + (inTour ? viewer.getHeight() / 4 : 1)
    const current = itemAt(items, offset, (id) => viewer.getTopForItem(id))

    if (current !== undefined) onCurrentPathChange?.(current.id)
  }

  return (
    <CodeView
      ref={ref}
      items={items}
      options={options}
      renderHeaderPrefix={renderHeaderPrefix}
      renderHeaderMetadata={renderHeaderMetadata}
      renderItemLead={renderItemLead}
      {...(props.renderAnnotation === undefined
        ? {}
        : { renderAnnotation: props.renderAnnotation })}
      {...(props.renderGutterUtility === null
        ? {}
        : { renderGutterUtility: props.renderGutterUtility })}
      {...(props.selectedLines === undefined ? {} : { selectedLines: props.selectedLines })}
      {...(props.onSelectedLinesChange === undefined
        ? {}
        : { onSelectedLinesChange: props.onSelectedLinesChange })}
      onScroll={onScroll}
      onRevealSearchMatch={(item) => onOpenChange(item.id, true)}
      className={cn(
        "@container/diff min-h-0 min-w-0 flex-1 overflow-auto outline-none",
        stickyHeaderClassName,
        inTour
          ? "[&_diffs-container]:rounded-t-[6px] [&_diffs-container]:bg-transparent"
          : "border-t [&_diffs-container]:shadow-[0_1px_0_var(--border)]",
      )}
    />
  )
}

export interface ChangedFilesViewProps extends Omit<
  DiffViewProps<LineNote>,
  | "annotationsFor"
  | "loadDiffFiles"
  | "renderAnnotation"
  | "renderGutterUtility"
  | "onGutterUtilityClick"
  | "onLineSelectionEnd"
  | "selectedLines"
  | "onSelectedLinesChange"
  | "renderFileActions"
  | "collapsedWhenSuggested"
> {
  onCurrentPathChange: (path: string) => void
  reviewThreads: ReadonlyArray<LineReviewThread>
  drafts: DraftStore
  asks: AskStore
  replies: ReplyStore
  resolutions: Resolutions
  reactions: Reactions
  onReload: () => void
  viewedFiles: ViewedFilesStore
  onViewedChange: (paths: ReadonlyArray<string>, viewed: boolean) => void
  loadDiffFiles: FileDiffContentsLoader
  lowAttention: ReadonlySet<string>
  since?: { readonly look: SinceLook; readonly narrowed: boolean } | null
}

export function ChangedFilesView(props: ChangedFilesViewProps) {
  const { reviewThreads, drafts, asks, replies, resolutions, reactions, ...rest } = props
  const { onReload, viewedFiles, onViewedChange, lowAttention, since = null, ...diff } = rest
  const draftPlaces = useLineDraftPlaces(drafts)
  const askPlaces = useLineAskPlaces(asks)

  const isPullRequestLine = (path: string, side: DiffSide, line: number) =>
    since === null || !since.narrowed || since.look.isPullRequestLine(path, side, line)

  const onPullRequestLine = (place: {
    readonly path: string
    readonly side: DiffSide
    readonly line: number
  }) => isPullRequestLine(place.path, place.side, place.line)

  const annotationsFor = lineNoteAnnotations({
    reviewThreads: reviewThreads.filter(onPullRequestLine),
    drafts: draftPlaces.filter(onPullRequestLine),
    asks: askPlaces.filter(onPullRequestLine),
  } satisfies LineNotes)

  const renderGutterUtility = (
    getHoveredLine: () => HoveredLine | undefined,
    item: CodeViewItem<LineNote>,
  ) => (
    <Button
      type="button"
      aria-label="Start a Draft on this line"
      className="relative z-4 -mr-[calc(1lh-1ch)] size-[1lh] rounded-[4px] border-0 bg-(--diffs-modified-base) p-0 text-(--diffs-bg) hover:bg-(--diffs-modified-base)"
      onClick={() => {
        const hovered = getHoveredLine()

        if (hovered === undefined || item.type !== "diff") return

        const side = sideOf(hovered.side)

        if (
          inHunk(item.fileDiff, side, hovered.lineNumber) &&
          isPullRequestLine(item.id, side, hovered.lineNumber)
        ) {
          drafts.start(item.id, side, hovered.lineNumber)
        }
      }}
    >
      <Plus className="size-3.5" aria-hidden />
    </Button>
  )

  const viewFile = (path: string, viewed: boolean) => {
    onViewedChange([path], viewed)

    if (!viewed) return

    const done = viewedFiles.snapshot().viewed
    const after = diff.files.slice(diff.files.findIndex(({ file }) => file.path === path) + 1)
    const next = after.find(({ file }) => !done.has(file.path))

    if (next !== undefined)
      diff.ref.current?.scrollTo({ type: "item", id: next.file.path, align: "start" })
  }

  const renderFileActions = (path: string) => (
    <>
      {since !== null && <SinceLookedMark {...since} path={path} />}
      {lowAttention.has(path) && <LowAttentionMark />}
      {since?.look.noLongerChanged.has(path) !== true && (
        <ViewedCheckbox path={path} store={viewedFiles} onChange={viewFile} />
      )}
    </>
  )

  const renderAnnotation = (annotation: DiffLineAnnotation<LineNote>) =>
    renderNote(annotation.metadata, {
      drafts,
      asks,
      replies,
      resolutions,
      reactions,
      onReload,
    })

  return (
    <DiffView
      {...diff}
      annotationsFor={annotationsFor}
      renderAnnotation={renderAnnotation}
      renderGutterUtility={renderGutterUtility}
      renderFileActions={renderFileActions}
      collapsedWhenSuggested={lowAttention}
    />
  )
}

interface NoteContext {
  readonly drafts: DraftStore
  readonly asks: AskStore
  readonly replies: ReplyStore
  readonly resolutions: Resolutions
  readonly reactions: Reactions
  readonly onReload: () => void
}

function renderNote(note: LineNote, context: NoteContext) {
  const { drafts, asks, replies, resolutions, reactions, onReload } = context

  if (note.type === "ask") {
    return (
      <div className="px-3 py-2">
        <LineAsk store={asks} askKey={note.key} />
      </div>
    )
  }

  if (note.type === "draft") {
    return (
      <div className="px-3 py-2">
        <LineDraft
          store={drafts}
          draftKey={note.key}
          onReload={onReload}
          onAsk={() => {
            const taken = drafts.takeLocal(note.key)

            if (taken !== undefined) asks.ask(taken.place, taken.body)
          }}
        />
      </div>
    )
  }

  return (
    <div className="px-3 py-2">
      <ReviewThread
        reviewThread={note.reviewThread}
        replies={replies}
        resolutions={resolutions}
        reactions={reactions}
      />
    </div>
  )
}

function ViewedCheckbox(props: {
  path: string
  store: ViewedFilesStore
  onChange: (path: string, viewed: boolean) => void
}) {
  const viewed = useViewedFiles(props.store)
  const id = useId()
  const checked = viewed.viewed.has(props.path)

  return (
    <Label
      htmlFor={id}
      title={checked ? "Mark as not viewed" : "Mark as viewed"}
      className="shrink-0 cursor-pointer text-xs font-normal has-disabled:cursor-default has-disabled:opacity-50"
    >
      <Checkbox
        id={id}
        className="data-checked:border-viewed data-checked:bg-viewed data-checked:text-background dark:data-checked:bg-viewed"
        checked={checked}
        disabled={viewed.locked}
        aria-label={`Viewed: ${props.path}`}
        aria-busy={viewed.saving.has(props.path)}
        onCheckedChange={(next) => props.onChange(props.path, next)}
      />
      <span className="@max-sm/diff:sr-only">Viewed</span>
    </Label>
  )
}
