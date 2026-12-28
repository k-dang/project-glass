import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { isOutOfReach, isWebAddress, type Thread } from "@glass/contracts"
import { type ReactNode, use, useState } from "react"
import { Button } from "@/components/ui/button"
import { artifactKey, artifactViewAtom, TranscriptThread } from "./artifactView"
import { isLoopback } from "./browserAddress"
import { type HighlightItem, highlightItems, placeOf, useHighlights } from "./HighlightsPane"
import {
  endedTurnsStateAtom,
  FileLinks,
  isHtmlFile,
  isImageFile,
  isVideoFile,
  opensInApp,
  useLocatedFile,
  useThreadImage,
} from "./ThreadFiles"
import { useActiveTranscriptAtom, useThreadAtoms } from "./thread"
import { useWhenVisible } from "./useWhenVisible"
import { useOpenLink } from "./Visualization"

const SHOWN = 4

export const cardsCouldWakeSandbox = ({ sandbox }: Thread) =>
  sandbox !== null && isOutOfReach(sandbox.reach)

export const isForArtifactView = (target: string) =>
  isWebAddress(target)
    ? isLoopback(target)
    : isHtmlFile(target) || isImageFile(target) || isVideoFile(target)

export const useOpenTarget = (thread: Thread, readFile?: (path: string) => void) => {
  const showArtifact = useAtomSet(artifactViewAtom)
  const withFile = useLocatedFile(thread.id)
  const openLink = useOpenLink()

  const show = (target: string) =>
    showArtifact({ threadId: thread.id, artifact: { kind: "target", target } })

  return (target: string) => {
    if (isWebAddress(target) && !isLoopback(target)) openLink(target)
    else if (isForArtifactView(target)) show(target)
    else if (opensInApp(thread, target)) void withFile(target, window.glass.openFile)
    else (readFile ?? show)(target)
  }
}

function Thumbnail(props: {
  threadId: string
  path: string
  lastEnded: string | undefined
  madeIn: string
  icon: ReactNode
}) {
  const src = useThreadImage(props.threadId, props.path, props.lastEnded, props.madeIn)

  return src === null ? (
    props.icon
  ) : (
    <img src={src} alt="" decoding="async" className="size-full object-cover object-top" />
  )
}

function Card(props: {
  threadId: string
  item: HighlightItem
  lastEnded: string | undefined
  onOpen: () => void
}) {
  const { target, title, note } = props.item
  const { icon: Icon } = placeOf(target)
  const { setElement, visible } = useWhenVisible()
  const { open, shown } = useAtomValue(artifactViewAtom)

  const inView =
    open && shown?.threadId === props.threadId && artifactKey(shown.artifact) === target

  const icon = <Icon aria-hidden className="size-5" />

  return (
    <li>
      <Button
        variant="bare"
        title={note ?? target}
        aria-current={inView || undefined}
        onClick={props.onOpen}
        className="flex w-36 flex-col overflow-hidden rounded-lg border bg-card text-left outline-none transition-colors hover:border-foreground/25 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring aria-current:border-ring aria-current:ring-1 aria-current:ring-ring"
      >
        <span
          ref={setElement}
          className="flex h-20 items-center justify-center border-b bg-muted/40 text-muted-foreground"
        >
          {visible && isImageFile(target) ? (
            <Thumbnail
              threadId={props.threadId}
              path={target}
              lastEnded={props.lastEnded}
              madeIn={props.item.turnId}
              icon={icon}
            />
          ) : (
            icon
          )}
        </span>
        <span className="line-clamp-2 min-h-10 px-2 py-1 text-xs font-medium break-words">
          {title}
        </span>
      </Button>
    </li>
  )
}

export function HighlightCards(props: {
  thread: Thread
  turnIds?: ReadonlyArray<string>
  lastEnded?: string | null
}) {
  const { thread, turnIds } = props
  const fileLinks = use(FileLinks)

  const open = useOpenTarget(thread, fileLinks?.threadId === thread.id ? fileLinks.open : undefined)

  const [all, setAll] = useState(false)

  const items = highlightItems(useHighlights(thread.id)).filter(
    ({ turnId }) => turnIds === undefined || turnIds.includes(turnId),
  )

  const shown = all ? items : items.slice(0, SHOWN)

  if (items.length === 0) return null

  return (
    <ul aria-label="Highlights" className="flex flex-wrap items-center gap-2 pt-1">
      {shown.map((item) => (
        <Card
          key={item.target}
          threadId={thread.id}
          item={item}
          lastEnded={props.lastEnded ?? undefined}
          onOpen={() => open(item.target)}
        />
      ))}
      {shown.length < items.length && (
        <li>
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
            {items.length - shown.length} more
          </Button>
        </li>
      )}
    </ul>
  )
}

export function TurnHighlights(props: { turnIds: ReadonlyArray<string> }) {
  const thread = use(TranscriptThread)

  return (
    thread !== null &&
    !cardsCouldWakeSandbox(thread) && <CardsOfTurns thread={thread} turnIds={props.turnIds} />
  )
}

function CardsOfTurns(props: { thread: Thread; turnIds: ReadonlyArray<string> }) {
  const transcript = useActiveTranscriptAtom(useThreadAtoms())
  const { lastEnded } = useAtomValue(endedTurnsStateAtom(transcript))

  return <HighlightCards {...props} lastEnded={lastEnded} />
}
