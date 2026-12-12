import { RegistryContext, useAtomSet } from "@effect/atom-react"
import { Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/react/resizable"
import { cn } from "cn"
import { Atom } from "effect/reactivity"
import { X } from "lucide-react"
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { Button } from "@/components/ui/button"

export const threadPaneWidthAtom = Atom.make(560).pipe(Atom.keepAlive)

const Layout = createContext<{
  onCommit: (save: () => void) => () => void
  mainHidden: boolean
} | null>(null)

const useLayout = () => {
  const layout = use(Layout)

  if (layout === null) throw new Error("A side panel must be inside a SidePanelLayout")

  return layout
}

export function SidePanelLayout(props: {
  label: string
  mainHidden?: boolean
  children: ReactNode
}) {
  const committed = useRef<() => void>(undefined)

  const onCommit = useCallback((save: () => void) => {
    committed.current = save

    return () => {
      committed.current = undefined
    }
  }, [])

  return (
    <Resizable
      aria-label={props.label}
      onLayoutCommit={() => committed.current?.()}
      className="min-h-0 min-w-0 flex-1"
    >
      <Layout value={{ onCommit, mainHidden: props.mainHidden ?? false }}>{props.children}</Layout>
    </Resizable>
  )
}

const onWindowResize = (change: () => void) => {
  window.addEventListener("resize", change)

  return () => window.removeEventListener("resize", change)
}

const windowWidth = () => window.innerWidth

export function SidePanelMain(props: { children: ReactNode }) {
  return (
    <ResizablePanel minSize="20rem" hidden={useLayout().mainHidden} className="flex min-h-0">
      {props.children}
    </ResizablePanel>
  )
}

export function SidePanel(props: {
  name: string
  heading: ReactNode
  actions?: ReactNode
  width: Atom.Writable<number>
  onClose: () => void
  children: ReactNode
}) {
  const registry = use(RegistryContext)
  const [width] = useState(() => registry.get(props.width))
  const setWidth = useAtomSet(props.width)
  const { onCommit, mainHidden } = useLayout()
  const panel = useRef<HTMLElement>(null)
  const maxWidth = Math.round(useSyncExternalStore(onWindowResize, windowWidth) * 0.6)

  useEffect(
    () =>
      onCommit(() => {
        if (panel.current !== null) setWidth(panel.current.offsetWidth)
      }),
    [onCommit, setWidth],
  )

  return (
    <>
      {!mainHidden && (
        <ResizableHandle
          aria-label={`Resize the ${props.name}`}
          className="relative z-10 -mr-px w-px outline-none focus-visible:bg-ring data-dragging:bg-ring data-hovering:bg-ring"
        />
      )}
      <ResizablePanel
        defaultSize={`${width}px`}
        minSize="20rem"
        maxSize={`${maxWidth}px`}
        render={<aside ref={panel} aria-label={props.name} />}
        className={cn("flex flex-col bg-background", mainHidden ? "grow!" : "border-l")}
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-5">
          <h2 className="min-w-0 flex-1 truncate font-medium">{props.heading}</h2>
          {props.actions}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Close the ${props.name}`}
            onClick={props.onClose}
          >
            <X aria-hidden />
          </Button>
        </header>
        {props.children}
      </ResizablePanel>
    </>
  )
}
