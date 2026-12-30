import { TabsList, TabsTab } from "@ui-sdk/react/tabs"
import type { Atom } from "effect/reactivity"
import { cn } from "cn"
import { type LucideIcon, Plus, X } from "lucide-react"
import { type ReactNode, type Ref, useEffect, useRef } from "react"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { KeptView } from "./inBackground"
import { SidePanel } from "./SidePanel"

export interface PaneTab {
  readonly id: string
  readonly label: string
  readonly hint?: string
  readonly icon?: LucideIcon
  readonly tone?: string
  readonly content: ReactNode
}

export function TabbedSidePanel(props: {
  tabs: ReadonlyArray<PaneTab>
  selected: string
  width: Atom.Writable<number>
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onNewTab: () => void
  ref: Ref<HTMLDivElement>
}) {
  const { tabs, selected, onSelect, onClose } = props

  return (
    <SidePanel name="Side panel" width={props.width}>
      <Tabs
        ref={props.ref}
        value={selected}
        onValueChange={onSelect}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
          <TabsList
            aria-label="Open panes"
            className="no-scrollbar flex h-full min-w-0 items-center gap-1 overflow-x-auto"
          >
            {tabs.map((tab) => (
              <Tab
                key={tab.id}
                tab={tab}
                selected={tab.id === selected}
                onClose={() => onClose(tab.id)}
              />
            ))}
          </TabsList>
          <Button variant="ghost" size="icon-sm" aria-label="New tab" onClick={props.onNewTab}>
            <Plus aria-hidden />
          </Button>
        </div>
        <TabsContent value={selected} className="relative min-h-0">
          {tabs.map(({ id, content }) => (
            <KeptView key={id} shown={id === selected}>
              {content}
            </KeptView>
          ))}
        </TabsContent>
      </Tabs>
    </SidePanel>
  )
}

function Tab(props: { tab: PaneTab; selected: boolean; onClose: () => void }) {
  const { selected } = props
  const { id, label, hint, icon: Icon, tone } = props.tab
  const element = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (selected) element.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [selected])

  return (
    <div
      ref={element}
      role="presentation"
      onMouseDown={(event) => {
        if (event.button === 1) event.preventDefault()
      }}
      onAuxClick={(event) => {
        if (event.button === 1) props.onClose()
      }}
      className={cn(
        "group/pane-tab relative flex h-7 max-w-48 shrink-0 items-center rounded-md text-sm",
        selected ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50",
      )}
    >
      <TabsTab
        value={id}
        title={hint}
        className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md pr-7 pl-2 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {Icon && <Icon aria-hidden className={cn("size-3.5 shrink-0", tone)} />}
        <span className="truncate">{label}</span>
      </TabsTab>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Close ${label}`}
        onClick={props.onClose}
        className={cn(
          "absolute right-1 size-5",
          !selected && "opacity-0 group-hover/pane-tab:opacity-100 focus-visible:opacity-100",
        )}
      >
        <X aria-hidden />
      </Button>
    </div>
  )
}
