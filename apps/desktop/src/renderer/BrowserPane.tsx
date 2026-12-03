import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  BROWSER_PARTITION,
  reachesSandbox,
  sandboxBrowserPartition,
} from "@glass/contracts/desktop"
import { Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  ArrowLeft,
  ArrowRight,
  Bug,
  ExternalLink,
  LoaderCircle,
  MousePointerClick,
  RotateCw,
  X,
} from "lucide-react"
import {
  createContext,
  type FormEvent,
  type KeyboardEvent,
  memo,
  type Ref,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Toggle } from "@/components/ui/toggle"
import { Backend, backendRuntime } from "./backend"
import { browserControlAtom } from "./answerBrowserPageRequests"
import { addressOf, isLoopback, pageOf, webAddress } from "./browserAddress"
import {
  liveBrowserPage,
  openBrowserPage,
  remembered,
  showBrowserPage,
  shownBrowserPage,
  useBrowserPageStarted,
  usePaneBrowserPage,
} from "./browserPages"
import { browserPane, browserPaneOf, canPick, noteEditorOf } from "./browserPaneState"
import { fileName } from "./fileName"
import { PageNotes } from "./PageNotes"
import { SidePanel, threadPaneWidthAtom } from "./SidePanel"

export const BrowserLinks = createContext<{
  readonly open: (address: string) => void
} | null>(null)

export interface BrowserPaneHandle {
  readonly open: (address: string) => void
}

const handBackBrowserAtom = backendRuntime.fn((threadId: string) =>
  Backend.use((backend) => backend.HandBackBrowser({ threadId })),
)

function BrowserControlBar(props: { threadId: string }) {
  const { threadId } = props
  const controls = AsyncResult.getOrElse(useAtomValue(browserControlAtom), () => [])
  const control = controls.find((each) => each.threadId === threadId)
  const handBack = useAtomSet(handBackBrowserAtom)

  if (control === undefined) return null

  return (
    <div className="flex min-h-9 items-center gap-2 border-b bg-muted/50 px-3 py-1 text-xs">
      {control.agentUsing && (
        <output
          aria-label="Agent is using the browser"
          className="flex items-center gap-1.5 font-medium"
        >
          <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
          Agent is using the browser
        </output>
      )}
      {control.userTookOver && (
        <>
          <span className="text-muted-foreground">You took over the browser.</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="ml-auto"
            onClick={() => handBack(threadId)}
          >
            Hand back to agent
          </Button>
        </>
      )}
    </div>
  )
}

const LOAD_ABORTED = -3

function useWhenTurnEnds(lastEnded: string | null, run: () => void) {
  const seen = useRef(lastEnded)
  const onEnded = useEffectEvent(run)

  useEffect(() => {
    if (seen.current === lastEnded) return

    seen.current = lastEnded
    onEnded()
  }, [lastEnded])
}

export const BrowserPane = memo(function BrowserPane(props: {
  threadId: string
  sandbox: boolean
  address: string | null
  lastEnded: string | null
  onClose: () => void
  ref: Ref<BrowserPaneHandle>
}) {
  const { threadId, sandbox, address: opening, lastEnded, onClose, ref } = props

  const [first] = useState(
    () => opening ?? (liveBrowserPage(threadId) === null ? remembered(threadId) : null),
  )

  const [shown] = useState(() => shownBrowserPage(threadId))

  const [state, dispatch] = useReducer(browserPane, null, () => {
    const opened = browserPaneOf(first)

    return shown === null ? opened : browserPane(opened, { type: "navigated", url: shown.url })
  })

  const view = usePaneBrowserPage(
    threadId,
    sandbox ? sandboxBrowserPartition(threadId) : BROWSER_PARTITION,
    first,
  )

  const started = useBrowserPageStarted(threadId)
  const slot = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [title, setTitle] = useState(shown?.title ?? "")

  const [history, setHistory] = useState({
    back: shown?.back ?? false,
    forward: shown?.forward ?? false,
  })

  const [loading, setLoading] = useState(false)
  const addressInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (first === null) addressInput.current?.focus()
  }, [first])

  const open = (address: string) => {
    setDraft(null)
    dispatch({ type: "opened", address })
    openBrowserPage(threadId, address)
  }

  useImperativeHandle(ref, () => ({ open }))

  useEffect(() => {
    if (view === null) return undefined

    const navigated = (url: string) => {
      dispatch({ type: "navigated", url })
      setHistory({ back: view.canGoBack(), forward: view.canGoForward() })
    }

    let loads = 0

    const onNavigate = (event: { readonly url: string }) => {
      loads++
      navigated(event.url)
    }

    const onNavigateInPage = (event: { readonly url: string; readonly isMainFrame: boolean }) => {
      if (event.isMainFrame) navigated(event.url)
    }

    const onFailed = (event: {
      readonly errorCode: number
      readonly validatedURL: string
      readonly isMainFrame: boolean
    }) => {
      if (!sandbox || !event.isMainFrame || event.errorCode === LOAD_ABORTED) return

      const failed = ++loads

      if (!reachesSandbox(webAddress(event.validatedURL)?.hostname ?? ""))
        return dispatch({ type: "failed", sandboxStopped: false })

      void window.glass
        .sandboxStopped(threadId)
        .catch(() => false)
        .then((sandboxStopped) => {
          if (failed === loads) dispatch({ type: "failed", sandboxStopped })
        })
    }

    const onTitle = (event: { readonly title: string }) => setTitle(event.title)
    const onLoading = () => setLoading(true)
    const onLoaded = () => setLoading(false)

    view.addEventListener("did-navigate", onNavigate)
    view.addEventListener("did-navigate-in-page", onNavigateInPage)
    view.addEventListener("did-fail-load", onFailed)
    view.addEventListener("page-title-updated", onTitle)
    view.addEventListener("did-start-loading", onLoading)
    view.addEventListener("did-stop-loading", onLoaded)

    return () => {
      loads++
      view.removeEventListener("did-navigate", onNavigate)
      view.removeEventListener("did-navigate-in-page", onNavigateInPage)
      view.removeEventListener("did-fail-load", onFailed)
      view.removeEventListener("page-title-updated", onTitle)
      view.removeEventListener("did-start-loading", onLoading)
      view.removeEventListener("did-stop-loading", onLoaded)
    }
  }, [view, sandbox, threadId])

  const { shows, address, notes } = state

  const page = useMemo(
    () => (address === null ? null : pageOf(threadId, address)),
    [threadId, address],
  )

  const showsFile = page !== null && Predicate.isTagged(page, "FilePage")

  useWhenTurnEnds(lastEnded, () => {
    if (showsFile) view?.reload()
  })

  const go = (event: FormEvent) => {
    event.preventDefault()

    const next = addressOf(draft ?? state.bar)

    if (next !== null) open(next)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") dispatch({ type: "pickToggled", on: false })
  }

  const showsPage = shows.tag === "page"

  useEffect(() => {
    showBrowserPage(threadId, showsPage ? slot.current : null)

    return () => showBrowserPage(threadId, null)
  }, [threadId, showsPage])

  const web = webAddress(address)
  const file = showsFile ? fileName(page.path) : null
  const pickable = view !== null && page !== null && canPick(state)
  const editing = noteEditorOf(notes) !== null

  return (
    <SidePanel
      name="Browser"
      heading={title || file || web?.host || "Browser"}
      width={threadPaneWidthAtom}
      onClose={onClose}
      actions={
        <>
          {web !== null && !(sandbox && isLoopback(web.href)) && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Open in your browser"
              title="Open in your browser"
              onClick={() => window.open(web.href)}
            >
              <ExternalLink aria-hidden />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Open DevTools"
            title="Open DevTools"
            disabled={!started}
            onClick={() => view?.openDevTools()}
          >
            <Bug aria-hidden />
          </Button>
        </>
      }
    >
      <div role="presentation" className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
        <div className="flex items-center gap-1 border-b px-3 py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Previous page"
            disabled={!history.back}
            onClick={() => view?.goBack()}
          >
            <ArrowLeft aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Next page"
            disabled={!history.forward}
            onClick={() => view?.goForward()}
          >
            <ArrowRight aria-hidden />
          </Button>
          {loading ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Stop loading"
              onClick={() => view?.stop()}
            >
              <X aria-hidden />
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Reload"
              disabled={address === null && shows.tag !== "stopped"}
              onClick={() => view?.reload()}
            >
              <RotateCw aria-hidden />
            </Button>
          )}
          <form className="flex min-w-0 flex-1" onSubmit={go}>
            <Input
              aria-label="Address"
              className="h-7 min-w-0 flex-1"
              placeholder="Type an address, like localhost:3000"
              spellCheck={false}
              ref={addressInput}
              value={draft ?? state.bar}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => setDraft(null)}
            />
          </form>
          <Toggle
            variant="outline"
            size="sm"
            pressed={notes.tag === "picking"}
            disabled={!pickable || editing}
            onPressedChange={(on) => dispatch({ type: "pickToggled", on })}
          >
            <MousePointerClick data-icon="inline-start" aria-hidden />
            Pick element
          </Toggle>
        </div>
        <BrowserControlBar threadId={threadId} />
        {pickable && (
          <p className="border-b px-3 py-1.5 text-xs text-muted-foreground">
            {notes.tag === "picking"
              ? "Click part of the page to leave a Feedback note. Esc to stop."
              : "Select text, or pick an element, to leave a Feedback note."}
          </p>
        )}
        <div ref={slot} className="relative min-h-0 flex-1">
          {view !== null && started && page !== null && (
            <PageNotes
              view={view}
              threadId={threadId}
              page={page}
              notes={notes}
              dispatch={dispatch}
            />
          )}
          {shows.tag === "stopped" && (
            <p className="absolute inset-0 bg-background p-5 text-sm text-muted-foreground">
              This Thread's Sandbox is stopped, so this page can't load. Send the Thread a message
              to wake it, then reload.
            </p>
          )}
          {shows.tag === "nothing" && (
            <p className="absolute inset-0 bg-background p-5 text-sm text-muted-foreground">
              Type an address to open a page beside this Thread.
            </p>
          )}
        </div>
      </div>
    </SidePanel>
  )
})
