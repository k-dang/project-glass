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

const unplayable = {
  title: "Couldn't play this video",
  detail: "It may be gone, or in a format Glass can't play.",
}

export function ThreadVideo(props: { thread: Thread; path: string; lastEnded: string | null }) {
  const { thread, path, lastEnded } = props
  const local = Predicate.isTagged(thread.place, "local")
  const background = use(InBackground)
  const endpoint = Option.getOrNull(AsyncResult.value(useAtomValue(backendEndpointAtom)))
  const withFile = useLocatedFile(thread.id)
  const video = useRef<HTMLVideoElement>(null)
  const resumeAt = useRef(0)
  const [asOf, setAsOf] = useState(lastEnded)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)

  const source =
    endpoint === null
      ? null
      : backendUrl(endpoint, THREAD_FILES_PATH, [thread.place._tag, thread.id, path])

  useEffect(() => {
    if (background) video.current?.pause()
  }, [background])

  useWhenTurnEnds(lastEnded, playing || background, () => {
    if (video.current !== null) resumeAt.current = video.current.currentTime

    setFailed(false)
    setAsOf(lastEnded)
  })

  return (
    <>
      {local && <ShowInFolder threadId={thread.id} path={path} />}
      <div className="min-h-0 flex-1 p-5">
        {failed ? (
          <ProblemAlert
            problem={unplayable}
            action={
              local
                ? {
                    label: "Open in its default app",
                    run: () => void withFile(path, window.glass.openFile),
                  }
                : undefined
            }
          />
        ) : (
          source !== null && (
            // oxlint-disable-next-line jsx-a11y/media-has-caption -- An agent's recording comes without captions.
            <video
              ref={video}
              aria-label={fileName(path)}
              // WARNING: Chromium replays a video it already loaded from the same address, even after the file changed.
              src={`${source}&as-of=${asOf ?? ""}`}
              controls
              className="size-full object-contain"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onLoadedMetadata={({ currentTarget }) => {
                currentTarget.currentTime = resumeAt.current
              }}
              onError={() => {
                setPlaying(false)
                setFailed(true)
              }}
            />
          )
        )}
      </div>
    </>
  )
}
