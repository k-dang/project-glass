import { browserPartitionOf } from "@glass/contracts/desktop"
import { Predicate } from "effect"
import {
  ArrowLeft,
  ArrowRight,
  Bug,
  ExternalLink,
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
  useCallback,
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
import { addressOf, isLoopback, pageOf, rememberedKey, webAddress } from "./browserAddress"
import { browserPane, browserPaneOf, canPick, noteEditorOf } from "./browserPaneState"
import { fileName } from "./fileName"
import { PageNotes } from "./PageNotes"
import { PaneHeader } from "./SidePanel"

export const BrowserLinks = createContext<{
  readonly open: (address: string) => void
} | null>(null)

export interface BrowserPaneHandle {
  readonly open: (address: string) => void
}

export const rememberAddress = (threadId: string, url: string) => {
  if (url !== "about:blank") localStorage.setItem(rememberedKey(threadId), url)
}

const LOAD_ABORTED = -3

const load = (view: HTMLWebViewElement, address: string) =>
  void view.loadURL(address).catch(() => undefined)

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
  lastEnded: string | null
  address?: string
  ref?: Ref<BrowserPaneHandle>
}) {
  const { threadId, sandbox, lastEnded, ref } = props
  const inArtifactView = props.address !== undefined

  const [first] = useState(() => props.address ?? localStorage.getItem(rememberedKey(threadId)))
  const [state, dispatch] = useReducer(browserPane, first, browserPaneOf)
  const [view, setReadyView] = useState<HTMLWebViewElement | null>(null)
  const [request, setRequest] = useState({ address: first })
  const navigation = useRef(0)
  const [draft, setDraft] = useState<string | null>(null)
  const [title, setTitle] = useState("")
  const [history, setHistory] = useState({ back: false, forward: false })

  const [loading, setLoading] = useState(false)
  const addressInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (first === null) addressInput.current?.focus()
  }, [first])

  const open = (address: string) => {
    navigation.current += 1
    setDraft(null)
    dispatch({ type: "opened", address })

    setRequest({ address })
  }

  useImperativeHandle(ref, () => ({ open }))

  useEffect(() => {
    if (view !== null && request.address !== null) load(view, request.address)
  }, [view, request])

  const attach = useCallback(
    (guest: HTMLWebViewElement | null) => {
      if (guest === null) return undefined

      const onReady = () => {
        guest.removeEventListener("dom-ready", onReady)

        setReadyView(guest)
      }

      const navigated = (url: string) => {
        navigation.current += 1

        if (!inArtifactView) rememberAddress(threadId, url)
        dispatch({ type: "navigated", url })
        setHistory({ back: guest.canGoBack(), forward: guest.canGoForward() })
      }

      const onNavigate = (event: { readonly url: string }) => {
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

        navigation.current += 1
        const failed = navigation.current

        if (!isLoopback(event.validatedURL))
          return dispatch({ type: "failed", sandboxStopped: false })

        void window.glass
          .sandboxStopped(threadId)
          .catch(() => false)
          .then((sandboxStopped) => {
            if (failed === navigation.current) dispatch({ type: "failed", sandboxStopped })
          })
      }

      const onTitle = (event: { readonly title: string }) => setTitle(event.title)

      const onLoading = () => {
        navigation.current += 1
        setLoading(true)
      }

      const onLoaded = () => setLoading(false)

      guest.addEventListener("dom-ready", onReady)
      guest.addEventListener("did-navigate", onNavigate)
      guest.addEventListener("did-navigate-in-page", onNavigateInPage)
      guest.addEventListener("did-fail-load", onFailed)
      guest.addEventListener("page-title-updated", onTitle)
      guest.addEventListener("did-start-loading", onLoading)
      guest.addEventListener("did-stop-loading", onLoaded)

      return () => {
        navigation.current += 1
        setReadyView(null)
        guest.removeEventListener("dom-ready", onReady)
        guest.removeEventListener("did-navigate", onNavigate)
        guest.removeEventListener("did-navigate-in-page", onNavigateInPage)
        guest.removeEventListener("did-fail-load", onFailed)
        guest.removeEventListener("page-title-updated", onTitle)
        guest.removeEventListener("did-start-loading", onLoading)
        guest.removeEventListener("did-stop-loading", onLoaded)
      }
    },
    [inArtifactView, sandbox, threadId],
  )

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
    if (event.key !== "Escape" || notes.tag !== "picking") return

    event.preventDefault()
    dispatch({ type: "pickToggled", on: false })
  }

  const web = webAddress(address)
  const file = showsFile ? fileName(page.path) : null
  const pickable = view !== null && page !== null && canPick(state)
  const editing = noteEditorOf(notes) !== null

  return (
    <>
      {!inArtifactView && (
        <PaneHeader
          heading={title || file || web?.host || "Browser"}
          actions={
            <>
              {web !== null && !(sandbox && isLoopback(web.href)) && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Open in your browser"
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
                disabled={view === null}
                onClick={() => view?.openDevTools()}
              >
                <Bug aria-hidden />
              </Button>
            </>
          }
        />
      )}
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
        {pickable && (
          <p className="border-b px-3 py-1.5 text-xs text-muted-foreground">
            {notes.tag === "picking"
              ? "Click part of the page to leave a Feedback note. Esc to stop."
              : "Select text, or pick an element, to leave a Feedback note."}
          </p>
        )}
        <div className="relative min-h-0 flex-1">
          <webview
            ref={attach}
            partition={browserPartitionOf(threadId, sandbox)}
            src="about:blank"
            className="absolute inset-0 size-full"
          />
          {view !== null && page !== null && (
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
    </>
  )
})
