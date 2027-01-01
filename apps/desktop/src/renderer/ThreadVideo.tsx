import { useAtomValue } from "@effect/atom-react"
import { type Thread, THREAD_FILES_PATH } from "@glass/contracts"
import { Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Maximize2 } from "lucide-react"
import { use, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { backendUrl } from "../backendUrl"
import { TranscriptThread } from "./artifactView"
import { backendEndpointAtom } from "./backend"
import { fileName } from "./fileName"
import { InBackground } from "./inBackground"
import { ProblemAlert } from "./ProblemAlert"
import { FileLinks, InsideFileLink, MediaAlt, ShowInFolder, useLocatedFile } from "./ThreadFiles"
import { useWhenTurnEnds } from "./useWhenTurnEnds"
import { useWhenVisible } from "./useWhenVisible"

const isLocal = ({ place }: Thread) => Predicate.isTagged(place, "local")

const unplayable = {
  title: "Couldn't play this video",
  detail: "It may be gone, or in a format Glass can't play.",
}

interface VideoProps {
  readonly thread: Thread
  readonly path: string
  readonly lastEnded: string | null
}

export function ThreadVideo(props: VideoProps) {
  const { thread, path } = props

  return (
    <>
      {isLocal(thread) && <ShowInFolder threadId={thread.id} path={path} />}
      <div className="min-h-0 flex-1 p-5">
        <VideoPlayer {...props} name={fileName(path)} />
      </div>
    </>
  )
}

export function InlineVideo(props: { path: string; alt: string | undefined }) {
  const thread = use(TranscriptThread)
  const links = use(FileLinks)
  const insideLink = use(InsideFileLink)
  const { setElement, visible } = useWhenVisible()
  const { path } = props
  const name = props.alt || fileName(path)

  if (thread === null || links === null || insideLink) return <MediaAlt text={name} />

  return (
    <span
      ref={setElement}
      className="group/video relative flex aspect-video w-full max-w-120 items-center rounded-md border bg-muted/40 has-data-[slot=alert]:aspect-auto has-data-[slot=alert]:border-0 has-data-[slot=alert]:bg-transparent"
    >
      {visible && (
        <VideoPlayer
          thread={thread}
          path={path}
          name={name}
          lastEnded={links.lastEnded ?? null}
          onExpand={() => links.open(path)}
        />
      )}
    </span>
  )
}

interface PlayerProps extends VideoProps {
  readonly name: string
  readonly onExpand?: () => void
}

function VideoPlayer(props: PlayerProps) {
  const { thread, path } = props
  const endpoint = Option.getOrNull(AsyncResult.value(useAtomValue(backendEndpointAtom)))

  const source =
    endpoint === null
      ? null
      : backendUrl(endpoint, THREAD_FILES_PATH, [thread.place._tag, thread.id, path])

  return source === null ? null : <Player key={source} {...props} source={source} />
}

const pauseOthers = (playing: HTMLVideoElement) => {
  for (const video of playing.ownerDocument.querySelectorAll("video"))
    if (video !== playing) video.pause()
}

function Player(props: PlayerProps & { source: string }) {
  const { thread, path, name, onExpand } = props
  const background = use(InBackground)
  const withFile = useLocatedFile(thread.id)
  const video = useRef<HTMLVideoElement>(null)
  const [load, setLoad] = useState(() => ({ at: Date.now(), from: 0 }))
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (background) video.current?.pause()
  }, [background])

  const position = () => {
    const shown = video.current

    return shown === null || shown.readyState === 0 ? load.from : shown.currentTime
  }

  const reload = () => {
    setLoad({ at: Date.now(), from: position() })
    setFailed(false)
  }

  useWhenTurnEnds(props.lastEnded, playing || background, reload)

  if (failed)
    return (
      <ProblemAlert
        problem={unplayable}
        action={
          isLocal(thread)
            ? {
                label: "Open in its default app",
                run: () => void withFile(path, window.glass.openFile),
              }
            : { label: "Try again", run: reload }
        }
      />
    )

  return (
    <>
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- An agent's recording comes without captions. */}
      <video
        ref={video}
        aria-label={name}
        src={`${props.source}&as-of=${load.at}#t=${load.from}`}
        controls
        controlsList="nodownload"
        className="size-full rounded-[inherit] object-contain"
        onPlay={(event) => {
          pauseOthers(event.currentTarget)
          setPlaying(true)
        }}
        onPause={() => setPlaying(false)}
        onError={() => {
          setLoad({ at: load.at, from: position() })
          setPlaying(false)
          setFailed(true)
        }}
      />
      {onExpand !== undefined && (
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label={`Expand ${name}`}
          className="absolute top-2 right-2 opacity-0 transition-opacity group-hover/video:opacity-100 focus-visible:opacity-100"
          onClick={() => {
            video.current?.pause()
            onExpand()
          }}
        >
          <Maximize2 aria-hidden />
        </Button>
      )}
    </>
  )
}
