import { useAtomValue } from "@effect/atom-react"
import { type Thread, THREAD_FILES_PATH } from "@glass/contracts"
import { Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { use, useEffect, useRef, useState } from "react"
import { backendUrl } from "../backendUrl"
import { backendEndpointAtom } from "./backend"
import { fileName } from "./fileName"
import { InBackground } from "./inBackground"
import { ProblemAlert } from "./ProblemAlert"
import { ShowInFolder, useLocatedFile } from "./ThreadFiles"
import { useWhenTurnEnds } from "./useWhenTurnEnds"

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
  const endpoint = Option.getOrNull(AsyncResult.value(useAtomValue(backendEndpointAtom)))

  const source =
    endpoint === null
      ? null
      : backendUrl(endpoint, THREAD_FILES_PATH, [thread.place._tag, thread.id, path])

  return (
    <>
      {isLocal(thread) && <ShowInFolder threadId={thread.id} path={path} />}
      <div className="min-h-0 flex-1 p-5">
        {source !== null && <Player key={source} {...props} source={source} />}
      </div>
    </>
  )
}

function Player(props: VideoProps & { source: string }) {
  const { thread, path } = props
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
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- An agent's recording comes without captions.
    <video
      ref={video}
      aria-label={fileName(path)}
      // WARNING: Chromium replays a video it already loaded from the same address, even after the file changed.
      src={`${props.source}&as-of=${load.at}#t=${load.from}`}
      controls
      controlsList="nodownload"
      className="size-full object-contain"
      onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)}
      onError={() => {
        setLoad({ at: load.at, from: position() })
        setPlaying(false)
        setFailed(true)
      }}
    />
  )
}
