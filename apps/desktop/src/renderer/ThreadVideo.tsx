import { useAtomValue } from "@effect/atom-react"
import type { Thread } from "@glass/contracts"
import { Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { use, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { backendEndpointAtom } from "./backend"
import { threadFileSource } from "./browserAddress"
import { fileName } from "./fileName"
import { InBackground } from "./inBackground"
import { ShowInFolder, useLocatedFile } from "./ThreadFiles"
import { useWhenTurnEnds } from "./useWhenTurnEnds"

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

  useEffect(() => {
    if (background) video.current?.pause()
  }, [background])

  useWhenTurnEnds(lastEnded, playing, () => {
    resumeAt.current = video.current?.currentTime ?? 0
    setFailed(false)
    setAsOf(lastEnded)
  })

  return (
    <>
      {local && <ShowInFolder threadId={thread.id} path={path} />}
      {failed && (
        <div className="flex flex-col items-start gap-3 p-5 text-sm text-muted-foreground">
          <p>Couldn't play this video. It may be gone, or in a format Glass can't play.</p>
          {local && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void withFile(path, window.glass.openFile)}
            >
              Open in its default app
            </Button>
          )}
        </div>
      )}
      <div hidden={failed} className="min-h-0 flex-1 p-5">
        {endpoint !== null && (
          // oxlint-disable-next-line jsx-a11y/media-has-caption -- An agent's recording comes without captions.
          <video
            ref={video}
            aria-label={fileName(path)}
            src={threadFileSource(endpoint, thread.place._tag, thread.id, path, asOf)}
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
        )}
      </div>
    </>
  )
}
