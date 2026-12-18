import { useEffect, useMemo, useState } from "react"
import type { Shot } from "../shot.ts"
import { alt, schemesShown, src, type Framing, type Scheme, type SchemeChoice } from "./model.ts"

const decoded = new Map<string, Promise<HTMLImageElement>>()

const decode = (url: string) => {
  const cached = decoded.get(url)

  if (cached !== undefined) return cached

  const img = new Image()
  img.src = url

  const ready = img.decode().then(() => img)
  decoded.set(url, ready)

  void ready.catch(() => {
    if (decoded.get(url) === ready) decoded.delete(url)
  })

  return ready
}

interface Displayed {
  readonly shot: Shot
  readonly schemes: ReadonlyArray<Scheme>
  readonly framing: Framing
}

interface SingleStageProps {
  readonly shot: Shot
  readonly previous: Shot | undefined
  readonly next: Shot | undefined
  readonly scheme: SchemeChoice
  readonly framing: Framing
}

export const SingleStage = ({ shot, previous, next, scheme, framing }: SingleStageProps) => {
  const requested = useMemo(
    () => ({ shot, schemes: schemesShown(scheme), framing }),
    [shot, scheme, framing],
  )

  const [displayed, setDisplayed] = useState<Displayed | null>(null)
  const [failed, setFailed] = useState<Displayed | null>(null)
  const showRetry = failed === requested

  useEffect(() => {
    if (showRetry) return undefined

    const { schemes } = requested
    let live = true

    void Promise.all(
      schemes.map((shown) => decode(src(requested.shot, shown, requested.framing))),
    ).then(
      () => {
        if (live) setDisplayed(requested)
      },
      () => {
        if (live) setFailed(requested)
      },
    )

    const kept = [requested.shot, next, previous].flatMap((near) =>
      near === undefined ? [] : schemes.map((shown) => src(near, shown, requested.framing)),
    )

    for (const url of decoded.keys()) if (!kept.includes(url)) decoded.delete(url)

    for (const url of kept) void decode(url)

    return () => {
      live = false
    }
  }, [requested, previous, next, showRetry])

  const pair = displayed?.schemes.length === 2
  const urls = displayed?.schemes.map((shown) => src(displayed.shot, shown, displayed.framing))

  return (
    <>
      {showRetry && (
        <div className="load-error" role="alert">
          Couldn’t load {shot.name}.{displayed && " Showing the previous image."}
          <button type="button" onClick={() => setFailed(null)}>
            Retry
          </button>
        </div>
      )}
      <div className={pair ? "stage both" : "stage"} key={urls?.join()}>
        {displayed?.schemes.map((shown, index) => (
          <figure key={shown}>
            <img src={urls?.[index]} alt={alt(displayed.shot, shown)} />
            {pair && <figcaption>{shown === "light" ? "Light" : "Dark"}</figcaption>}
          </figure>
        ))}
      </div>
    </>
  )
}
