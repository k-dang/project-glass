import { useAtom } from "@effect/atom-react"
import { Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/react/resizable"
import { cn } from "cn"
import { Atom } from "effect/reactivity"
import { X } from "lucide-react"
import { createContext, type ReactNode, use, useCallback, useEffect, useRef } from "react"
import { Button } from "@/components/ui/button"

export const threadPaneWidthAtom = Atom.make(560).pipe(Atom.keepAlive)

const LayoutCommit = createContext((_onCommit: () => void) => () => {})

export function SidePanelLayout(props: {
  label: string
  mainHidden?: boolean
  main: ReactNode
  children: ReactNode
}) {
  const committed = useRef<() => void>(undefined)

  const onCommit = useCallback((save: () => void) => {
    committed.current = save

    return () => {
      if (committed.current === save) committed.current = undefined
    }
  }, [])

  return (
    <Resizable
      aria-label={props.label}
      onLayoutCommit={() => committed.current?.()}
      className="min-h-0 min-w-0 flex-1"
    >
      <ResizablePanel minSize="20rem" hidden={props.mainHidden} className="flex min-h-0">
        {props.main}
      </ResizablePanel>
      <LayoutCommit value={onCommit}>{props.children}</LayoutCommit>
    </Resizable>
  )
}

export function SidePanel(props: {
  name: string
  heading: ReactNode
  actions?: ReactNode
  width: Atom.Writable<number>
  wide?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const [width, setWidth] = useAtom(props.width)
  const onCommit = use(LayoutCommit)
  const panel = useRef<HTMLElement>(null)

  useEffect(
    () =>
      onCommit(() => {
        if (panel.current !== null) setWidth(Math.round(panel.current.offsetWidth))
      }),
    [onCommit, setWidth],
  )

  return (
    <>
      {!props.wide && (
        <ResizableHandle
          aria-label={`Resize the ${props.name}`}
          className="relative z-10 -mr-px w-px outline-none focus-visible:bg-ring data-dragging:bg-ring data-hovering:bg-ring"
        />
      )}
      <ResizablePanel
        defaultSize={`${width}px`}
        minSize="320px"
        maxSize="60%"
        render={<aside ref={panel} aria-label={props.name} />}
        className={cn("flex flex-col bg-background", props.wide ? "grow!" : "border-l")}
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
