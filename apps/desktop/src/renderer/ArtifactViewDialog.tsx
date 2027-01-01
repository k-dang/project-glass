import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { type Highlights, isWebAddress, shownVisualizationOf, type Thread } from "@glass/contracts"
import { Link, useMatch, useRouter } from "@tanstack/react-router"
import { Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  ChartNoAxesColumn,
  ChevronLeft,
  ChevronRight,
  Map as PlanIcon,
  MessageSquareText,
  X,
} from "lucide-react"
import { useEffect, useState } from "react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Toggle } from "@/components/ui/toggle"
import { BrowserLinks, BrowserPane } from "./BrowserPane"
import { threadFileAddress } from "./browserAddress"
import { fileName } from "./fileName"
import { isForArtifactView, useOpenTarget } from "./HighlightCards"
import { highlightItems, placeOf, useHighlights } from "./HighlightsPane"
import { artifactKey, type Artifact, artifactViewAtom, VisualizationsAsLinks } from "./artifactView"
import { KeptView } from "./inBackground"
import { Decision, NoLongerAsking } from "./Decision"
import { type DecisionOfThread, decisionTitle, useDecisionsOf } from "./leadDecisions"
import { refusedHeldEscape } from "./refusedHeldEscape"
import { PaneHeader, SidePanel, SidePanelLayout, SidePanelMain } from "./SidePanel"
import { waitingLook } from "./standing"
import { threadAtoms, ThreadAtomsContext, useActiveTranscriptAtom, useThreadAtoms } from "./thread"
import {
  endedTurnsStateAtom,
  FileLinks,
  FilePane,
  isHtmlFile,
  isVideoFile,
  useFileLinks,
} from "./ThreadFiles"
import { threadsAtom } from "./threadsArea"
import { ThreadName } from "./ThreadName"
import { ThreadVideo } from "./ThreadVideo"
import { madeByToolsAtom } from "./toolCalls"
import { MarkTurnSeen, ThreadChat, TranscriptProblem } from "./ThreadChat"
import { VisualizationFrame } from "./Visualization"

const chatWidthAtom = Atom.make(440).pipe(Atom.keepAlive)

interface Entry {
  readonly artifact: Artifact
  readonly title: string
  readonly note?: string | undefined
}

const visualizationsAtom = madeByToolsAtom((call): Entry | null => {
  const shown = shownVisualizationOf(call)

  return shown === null
    ? null
    : { artifact: { kind: "visualization", ...shown }, title: shown.title }
})

const entriesOf = (
  decisions: ReadonlyArray<DecisionOfThread>,
  highlights: Highlights,
  visualizations: ReadonlyArray<Entry>,
): ReadonlyArray<Entry> => [
  ...decisions.map(({ threadId, name, asked }) => ({
    artifact: { kind: "decision", of: threadId } as const,
    title: decisionTitle(name, asked),
  })),
  ...highlightItems(highlights)
    .filter(({ target }) => isForArtifactView(target))
    .map(({ target, title, note }) => ({
      artifact: { kind: "target", target } as const,
      title,
      note,
    })),
  ...visualizations.toReversed(),
]

const titleOf = (artifact: Artifact) => {
  if (artifact.kind === "visualization") return artifact.title

  if (artifact.kind === "decision") return "Decision"

  const { target } = artifact

  return isWebAddress(target) ? placeOf(target).shown : fileName(target)
}

const artifactIcon = "size-4 shrink-0 text-muted-foreground"

function ArtifactIcon({ artifact, isPlan }: { artifact: Artifact; isPlan: boolean }) {
  if (artifact.kind === "decision") {
    const DecisionIcon = isPlan ? PlanIcon : waitingLook.icon

    return <DecisionIcon aria-hidden className={artifactIcon} />
  }

  const Icon = artifact.kind === "visualization" ? ChartNoAxesColumn : placeOf(artifact.target).icon

  return <Icon aria-hidden className={artifactIcon} />
}

export function ArtifactViewDialog() {
  const [{ open, shown, reopens }, show] = useAtom(artifactViewAtom)
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const thread = threads.find(({ id }) => id === shown?.threadId)

  return (
    <Dialog
      open={open && thread !== undefined}
      onOpenChange={(next, details) => {
        if (!refusedHeldEscape(details) && !next) show(null)
      }}
    >
      <DialogContent
        initialFocus="content"
        showCloseButton={false}
        className="inset-0 m-auto flex h-[calc(100vh-6rem)] w-[calc(100vw-4rem)] max-w-none translate-none flex-col gap-0 overflow-hidden bg-background p-0 sm:max-w-none"
      >
        {thread !== undefined && shown !== null && (
          <ThreadAtomsContext value={threadAtoms(thread.id)}>
            <ArtifactView
              key={thread.id}
              thread={thread}
              artifact={shown.artifact}
              reopens={reopens}
            />
          </ThreadAtomsContext>
        )}
      </DialogContent>
    </Dialog>
  )
}

function useKeptArtifacts(shown: Artifact) {
  const [kept, setKept] = useState<ReadonlyArray<Artifact>>([shown])

  if (!kept.some((artifact) => artifactKey(artifact) === artifactKey(shown)))
    setKept([...kept, shown])

  return kept
}

function ArtifactView(props: { thread: Thread; artifact: Artifact; reopens: number }) {
  const { thread, artifact, reopens } = props
  const show = useAtomSet(artifactViewAtom)
  const router = useRouter()
  const threadId = thread.sideChat?.of ?? thread.id
  const inView = useMatch({ from: "/threads/$threadId", shouldThrow: false })?.params.threadId
  const transcript = useActiveTranscriptAtom(useThreadAtoms())
  const { endedTurns, loaded, lastEnded } = useAtomValue(endedTurnsStateAtom(transcript))
  const openTarget = useOpenTarget(thread)
  const fileLinks = useFileLinks(thread.id, endedTurns, loaded, openTarget)
  const visualizations = useAtomValue(visualizationsAtom(transcript))

  const decisions = useDecisionsOf(thread, transcript)

  const decision = decisions.find(
    ({ threadId: about }) => artifact.kind === "decision" && about === artifact.of,
  )

  const [chatting, setChatting] = useState(
    decision === undefined || decision.asked.planDoc !== undefined,
  )

  const listed = entriesOf(decisions, useHighlights(thread.id), visualizations)

  const kept = useKeptArtifacts(artifact)
  const key = artifactKey(artifact)
  const listedAt = listed.findIndex((entry) => artifactKey(entry.artifact) === key)
  const { title, note }: Entry = listed[listedAt] ?? { artifact, title: titleOf(artifact) }

  useEffect(() => router.subscribe("onBeforeNavigate", () => show(null)), [router, show])

  const step = (by: number) => {
    const next = listed[listedAt + by]

    if (next !== undefined) show({ threadId: thread.id, artifact: next.artifact })
  }

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-3 border-b pr-3 pl-5">
        <ArtifactIcon artifact={artifact} isPlan={decision?.asked.planDoc !== undefined} />
        <DialogTitle className="max-w-[50%] shrink-0 truncate text-sm leading-normal">
          {title}
        </DialogTitle>
        <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{note}</p>
        {listedAt !== -1 && listed.length > 1 && (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Previous"
              disabled={listedAt === 0}
              onClick={() => step(-1)}
            >
              <ChevronLeft aria-hidden />
            </Button>
            <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
              {listedAt + 1} of {listed.length}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Next"
              disabled={listedAt === listed.length - 1}
              onClick={() => step(1)}
            >
              <ChevronRight aria-hidden />
            </Button>
          </div>
        )}
        <Toggle size="sm" aria-label="Chat" pressed={chatting} onPressedChange={setChatting}>
          <MessageSquareText aria-hidden />
        </Toggle>
        <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label="Close" />}>
          <X aria-hidden />
        </DialogClose>
      </header>
      <FileLinks value={fileLinks}>
        <BrowserLinks value={{ open: openTarget }}>
          <SidePanelLayout label="Artifact view layout">
            <SidePanelMain>
              <div className="relative min-h-0 min-w-0 flex-1">
                {kept.map((each) => (
                  <KeptView key={artifactKey(each)} shown={artifactKey(each) === key}>
                    <ArtifactContent
                      thread={thread}
                      artifact={each}
                      decisions={decisions}
                      lastEnded={lastEnded}
                      reopens={artifactKey(each) === key ? reopens : 0}
                    />
                  </KeptView>
                ))}
              </div>
            </SidePanelMain>
            {chatting && (
              <SidePanel name="Chat" width={chatWidthAtom}>
                <PaneHeader
                  heading={<ThreadName name={thread.name} />}
                  actions={
                    inView !== threadId && (
                      <Link
                        to="/threads/$threadId"
                        params={{ threadId }}
                        className={buttonVariants({ variant: "ghost", size: "sm" })}
                      >
                        Open the Thread
                      </Link>
                    )
                  }
                />
                <MarkTurnSeen threadId={thread.id} hidden={false} />
                <TranscriptProblem />
                <VisualizationsAsLinks value>
                  <ThreadChat thread={thread} narrow />
                </VisualizationsAsLinks>
              </SidePanel>
            )}
          </SidePanelLayout>
        </BrowserLinks>
      </FileLinks>
    </>
  )
}

function ArtifactContent(props: {
  thread: Thread
  artifact: Artifact
  decisions: ReadonlyArray<DecisionOfThread>
  lastEnded: string | null
  reopens: number
}) {
  const { thread, artifact, decisions, lastEnded, reopens } = props

  if (artifact.kind === "visualization")
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <VisualizationFrame id={artifact.id} title={artifact.title} />
      </div>
    )

  if (artifact.kind === "decision") {
    const decision = decisions.find(({ threadId }) => threadId === artifact.of)

    return decision === undefined ? (
      <div className="p-6">
        <NoLongerAsking />
      </div>
    ) : (
      <Decision {...decision} />
    )
  }

  const { target } = artifact

  if (isWebAddress(target) || isHtmlFile(target))
    return (
      <BrowserPane
        threadId={thread.id}
        sandbox={Predicate.isTagged(thread.place, "sandbox")}
        lastEnded={lastEnded}
        address={isWebAddress(target) ? target : threadFileAddress(thread.id, target)}
        reopens={reopens}
      />
    )

  if (isVideoFile(target))
    return <ThreadVideo thread={thread} path={target} lastEnded={lastEnded} />

  return (
    <FilePane
      threadId={thread.id}
      path={target}
      local={Predicate.isTagged(thread.place, "local")}
      lastEnded={lastEnded}
    />
  )
}
