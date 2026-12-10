import { Match } from "effect"
import { useEffect, useSyncExternalStore } from "react"

type PageHolder = "pane" | "agent"

interface PageAsk {
  readonly id: string
  readonly restoreLastPage: boolean
}

type PagePhase =
  | { readonly tag: "starting"; readonly first: string | null }
  | { readonly tag: "loading" }
  | { readonly tag: "ready" }

export interface BrowserPage {
  readonly pane: boolean
  readonly agent: boolean
  readonly phase: PagePhase
  readonly asks: ReadonlyArray<PageAsk>
}

export type PageChange =
  | { readonly type: "held"; readonly holder: PageHolder; readonly partition: string }
  | { readonly type: "released"; readonly holder: PageHolder }
  | {
      readonly type: "asked"
      readonly ask: PageAsk
      readonly partition: string
      readonly lastAddress: string | null
    }
  | { readonly type: "opened"; readonly address: string }
  | { readonly type: "started" }
  | { readonly type: "loaded" }

export type PageCommand =
  | { readonly type: "create"; readonly partition: string }
  | { readonly type: "remove" }
  | { readonly type: "load"; readonly address: string }
  | { readonly type: "answer"; readonly asks: ReadonlyArray<PageAsk> }
  | { readonly type: "refuse"; readonly asks: ReadonlyArray<PageAsk> }

type Step = readonly [BrowserPage | null, ReadonlyArray<PageCommand>]

const fresh = (first: string | null): BrowserPage => ({
  pane: false,
  agent: false,
  phase: { tag: "starting", first },
  asks: [],
})

const started = (page: BrowserPage) => page.phase.tag !== "starting"

const answerable = (phase: PagePhase, ask: PageAsk) =>
  phase.tag === "ready" || (phase.tag === "loading" && !ask.restoreLastPage)

const settled = (page: BrowserPage, commands: ReadonlyArray<PageCommand>): Step => {
  const ready = page.asks.filter((ask) => answerable(page.phase, ask))

  return ready.length === 0
    ? [page, commands]
    : [
        { ...page, asks: page.asks.filter((ask) => !ready.includes(ask)) },
        [...commands, { type: "answer", asks: ready }],
      ]
}

export const stepPage = (page: BrowserPage | null, change: PageChange): Step =>
  Match.value(change).pipe(
    Match.withReturnType<Step>(),
    Match.discriminatorsExhaustive("type")({
      held: ({ holder, partition }) =>
        page === null
          ? [{ ...fresh(null), [holder]: true }, [{ type: "create", partition }]]
          : [{ ...page, [holder]: true }, []],

      asked: ({ ask, partition, lastAddress }) => {
        const known = page ?? fresh(ask.restoreLastPage ? lastAddress : null)

        return settled(
          { ...known, agent: true, asks: [...known.asks, ask] },
          page === null ? [{ type: "create", partition }] : [],
        )
      },

      released: ({ holder }) => {
        if (page === null || !page[holder]) return [page, []]

        const refused: ReadonlyArray<PageCommand> =
          holder === "agent" && page.asks.length > 0 ? [{ type: "refuse", asks: page.asks }] : []

        const next = { ...page, [holder]: false, asks: holder === "agent" ? [] : page.asks }

        return next.pane || next.agent ? [next, refused] : [null, [...refused, { type: "remove" }]]
      },

      opened: ({ address }) => {
        if (page === null) return [page, []]

        return page.phase.tag === "starting"
          ? [{ ...page, phase: { tag: "starting", first: address } }, []]
          : [page, [{ type: "load", address }]]
      },

      started: () => {
        if (page === null || page.phase.tag !== "starting") return [page, []]

        return page.phase.first === null
          ? settled({ ...page, phase: { tag: "ready" } }, [])
          : settled({ ...page, phase: { tag: "loading" } }, [
              { type: "load", address: page.phase.first },
            ])
      },

      loaded: () =>
        page === null || page.phase.tag !== "loading"
          ? [page, []]
          : settled({ ...page, phase: { tag: "ready" } }, []),
    }),
  )

interface PageFrame {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

interface LivePage {
  readonly view: HTMLWebViewElement
  page: BrowserPage
  slot: HTMLElement | null
  frame: PageFrame | null
}

interface Waiting {
  readonly resolve: (view: HTMLWebViewElement) => void
  readonly reject: (cause: Error) => void
}

// WARNING: Chromium paints no frames for a page outside the window, so a hidden page stays on screen and see-through, or the agent's screenshots of it hang or come out tiled.
const hide = (view: HTMLWebViewElement) => {
  view.style.opacity = "0"
  view.style.pointerEvents = "none"
}

const rememberedKey = (threadId: string) => `glass.browserPane.${threadId}`

export const remembered = (threadId: string) => localStorage.getItem(rememberedKey(threadId))

const pages = new Map<string, LivePage>()

const waiting = new Map<string, Waiting>()

const listeners = new Set<() => void>()

let layer: HTMLDivElement | null = null

let placing = false

const changed = () => {
  for (const listener of listeners) listener()
}

const layerElement = () => {
  if (layer !== null && layer.isConnected) return layer

  layer = document.createElement("div")
  layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:10;overflow:hidden"
  document.body.append(layer)

  return layer
}

const createView = (threadId: string, partition: string) => {
  const view: HTMLWebViewElement = document.createElement("webview")
  view.setAttribute("partition", partition)
  view.setAttribute("src", "about:blank")
  view.style.cssText = "position:absolute;left:0;top:0;width:1280px;height:800px"
  hide(view)

  view.addEventListener("dom-ready", () => changeFrom(view, threadId, { type: "started" }))
  view.addEventListener("did-navigate", ({ url }) => remember(view, threadId, url))
  view.addEventListener("did-navigate-in-page", ({ url, isMainFrame }) => {
    if (isMainFrame) remember(view, threadId, url)
  })
  layerElement().append(view)

  return view
}

const settle = (asks: ReadonlyArray<PageAsk>, outcome: (each: Waiting) => void) => {
  for (const { id } of asks) {
    const each = waiting.get(id)
    waiting.delete(id)

    if (each !== undefined) outcome(each)
  }
}

const change = (threadId: string, next: PageChange) => {
  const live = pages.get(threadId)
  const [page, commands] = stepPage(live?.page ?? null, next)
  let view = live?.view

  for (const command of commands)
    switch (command.type) {
      case "create":
        view = createView(threadId, command.partition)
        break

      case "remove":
        view?.remove()
        break

      case "load": {
        const loading = view!
        void loading
          .loadURL(command.address)
          .catch(() => undefined)
          .then(() => changeFrom(loading, threadId, { type: "loaded" }))
        break
      }

      case "answer": {
        const answered = view!
        settle(command.asks, ({ resolve }) => resolve(answered))
        break
      }

      case "refuse":
        settle(command.asks, ({ reject }) =>
          reject(new Error("The Thread's Turn ended before its Browser page was ready")),
        )
        break
    }

  if (page === null) pages.delete(threadId)
  else if (live === undefined) pages.set(threadId, { view: view!, page, slot: null, frame: null })
  else live.page = page

  changed()
}

const changeFrom = (view: HTMLWebViewElement, threadId: string, next: PageChange) => {
  if (pages.get(threadId)?.view === view) change(threadId, next)
}

const remember = (view: HTMLWebViewElement, threadId: string, url: string) => {
  if (url !== "about:blank" && pages.get(threadId)?.view === view)
    localStorage.setItem(rememberedKey(threadId), url)
}

export const holdBrowserPage = (threadId: string, holder: PageHolder, partition: string) => {
  change(threadId, { type: "held", holder, partition })

  return pages.get(threadId)!.view
}

export const releaseBrowserPage = (threadId: string, holder: PageHolder) =>
  change(threadId, { type: "released", holder })

export const openBrowserPage = (threadId: string, address: string) =>
  change(threadId, { type: "opened", address })

export const askBrowserPage = (threadId: string, ask: PageAsk, partition: string) =>
  new Promise<HTMLWebViewElement>((resolve, reject) => {
    waiting.set(ask.id, { resolve, reject })
    change(threadId, {
      type: "asked",
      ask,
      partition,
      lastAddress: remembered(threadId),
    })
  })

const frameOf = (slot: HTMLElement | null): PageFrame | null => {
  const rect = slot?.isConnected === true ? slot.getBoundingClientRect() : null

  return rect === null || rect.width === 0 || rect.height === 0
    ? null
    : { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

const sameFrame = (a: PageFrame | null, b: PageFrame | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height)

const place = (page: LivePage) => {
  const frame = frameOf(page.slot)

  if (sameFrame(frame, page.frame)) return false

  page.frame = frame

  if (frame === null) {
    hide(page.view)

    return true
  }

  page.view.style.opacity = ""
  page.view.style.pointerEvents = "auto"
  page.view.style.left = `${frame.left}px`
  page.view.style.top = `${frame.top}px`
  page.view.style.width = `${frame.width}px`
  page.view.style.height = `${frame.height}px`

  return true
}

const placeAll = () => {
  let moved = false

  for (const page of pages.values()) moved = place(page) || moved

  if (moved) changed()

  placing = [...pages.values()].some(({ slot }) => slot !== null)

  if (placing) requestAnimationFrame(placeAll)
}

const keepPlacing = () => {
  if (placing) return

  placing = true
  requestAnimationFrame(placeAll)
}

export const showBrowserPage = (threadId: string, slot: HTMLElement | null) => {
  const page = pages.get(threadId)

  if (page === undefined) return

  page.slot = slot
  keepPlacing()
}

export const liveBrowserPage = (threadId: string) => pages.get(threadId)?.view ?? null

export const shownBrowserPage = (threadId: string) => {
  const live = pages.get(threadId)

  if (live === undefined || !started(live.page)) return null

  const { view } = live
  const url = view.getURL()

  return url === "about:blank"
    ? null
    : { url, title: view.getTitle(), back: view.canGoBack(), forward: view.canGoForward() }
}

export const whenAgentHolds = (threadId: string, run: () => void) => {
  let held = false

  const check = () => {
    const holds = pages.get(threadId)?.page.agent === true

    if (holds && !held) run()

    held = holds
  }

  check()

  return subscribe(check)
}

export const agentHeldThreads = () =>
  [...pages].flatMap(([threadId, { page }]) => (page.agent ? [threadId] : []))

export const agentPageOf = (webContentsId: number) =>
  [...pages].find(
    ([, { view, page }]) =>
      page.agent && started(page) && view.getWebContentsId() === webContentsId,
  )?.[0] ?? null

const subscribe = (listener: () => void) => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export const useBrowserPageFrame = (threadId: string) =>
  useSyncExternalStore(subscribe, () => pages.get(threadId)?.frame ?? null)

export const useBrowserPageStarted = (threadId: string) =>
  useSyncExternalStore(subscribe, () => {
    const live = pages.get(threadId)

    return live !== undefined && started(live.page)
  })

export const usePaneBrowserPage = (threadId: string, partition: string, first: string | null) => {
  useEffect(() => {
    holdBrowserPage(threadId, "pane", partition)

    if (first !== null) openBrowserPage(threadId, first)

    return () => releaseBrowserPage(threadId, "pane")
  }, [threadId, partition, first])

  return useSyncExternalStore(subscribe, () => pages.get(threadId)?.view ?? null)
}
