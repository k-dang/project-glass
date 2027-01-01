import type { DiffIndicators } from "@pierre/diffs"
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  FolderTree,
  Maximize2,
  Minimize2,
  Route,
  Rows2,
  Settings2,
} from "lucide-react"
import { type ReactNode, useId } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { Display } from "./ChangedFilesView"
import type { CollapseChoices } from "./changesView"
import { plural } from "./plural"
import type { ChangesOrder } from "./reviewsArea"

const indicatorStyles: ReadonlyArray<{ readonly value: DiffIndicators; readonly label: string }> = [
  { value: "bars", label: "Bars" },
  { value: "classic", label: "+ / −" },
  { value: "none", label: "None" },
]

function DisplaySwitch(props: {
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  const id = useId()

  return (
    <div className="flex items-center justify-between gap-4 py-1">
      <Label htmlFor={id} className="font-normal">
        {props.label}
      </Label>
      <Checkbox id={id} checked={props.checked} onCheckedChange={props.onCheckedChange} />
    </div>
  )
}

export function CollapseAllButton(props: {
  all: CollapseChoices["all"]
  onAllChange: (all: CollapseChoices["all"]) => void
}) {
  const collapsing = props.all !== "collapsed"
  const label = collapsing ? "Collapse all files" : "Expand all files"

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      onClick={() => props.onAllChange(collapsing ? "collapsed" : "expanded")}
    >
      {collapsing ? <ChevronsDownUp aria-hidden /> : <ChevronsUpDown aria-hidden />}
    </Button>
  )
}

export function ChangesToolbar(props: {
  filePanelToggle: ReactNode
  fileCount: number | "loading"
  viewed: { readonly count: number; readonly of: number } | null
  display: Display
  onDisplayChange: (display: Display) => void
  all: CollapseChoices["all"]
  onAllChange: (all: CollapseChoices["all"]) => void
  tourOrder: {
    readonly current: ChangesOrder
    readonly onChange: (order: ChangesOrder) => void
  } | null
  expand: {
    readonly label: string
    readonly on: boolean
    readonly onChange: (on: boolean) => void
  } | null
  agentWork: ReactNode
}) {
  const { display, onDisplayChange, tourOrder, expand } = props
  const set = (change: Partial<Display>) => onDisplayChange({ ...display, ...change })
  const split = display.diffStyle === "split"
  const styleLabel = split ? "Show unified diffs" : "Show split diffs"

  return (
    <div className="flex flex-wrap items-center gap-1 px-2 py-2 text-xs whitespace-nowrap text-muted-foreground @lg/changes:px-6 @lg/changes:text-sm">
      {props.filePanelToggle}
      <span
        className={props.viewed === null ? undefined : "@max-xl/changes:sr-only"}
        aria-busy={props.fileCount === "loading"}
      >
        {props.fileCount === "loading"
          ? "Loading changes…"
          : `${plural(props.fileCount, "file")} changed`}
      </span>
      <span className="flex-1" />
      {props.agentWork}
      {props.viewed !== null && (
        <span className="tabular-nums @lg/changes:mr-2" aria-live="polite">
          {props.viewed.count}/{props.viewed.of} viewed
        </span>
      )}
      {expand !== null && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={expand.label}
          aria-pressed={expand.on}
          aria-keyshortcuts="F"
          title={
            expand.on ? `Exit ${expand.label.toLowerCase()} (F or Esc)` : `${expand.label} (F)`
          }
          onClick={() => expand.onChange(!expand.on)}
        >
          {expand.on ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
        </Button>
      )}
      <CollapseAllButton all={props.all} onAllChange={props.onAllChange} />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={styleLabel}
        title={styleLabel}
        onClick={() => set({ diffStyle: split ? "unified" : "split" })}
      >
        {split ? <Rows2 aria-hidden /> : <Columns2 aria-hidden />}
      </Button>
      <Popover>
        <PopoverTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Display settings"
              title="Display settings"
            />
          }
        >
          <Settings2 aria-hidden />
        </PopoverTrigger>
        <PopoverContent align="end" className="w-60 text-sm">
          <DisplaySwitch
            label="Word wrap"
            checked={display.wrap}
            onCheckedChange={(wrap) => set({ wrap })}
          />
          <DisplaySwitch
            label="Line numbers"
            checked={display.lineNumbers}
            onCheckedChange={(lineNumbers) => set({ lineNumbers })}
          />
          <DisplaySwitch
            label="Backgrounds"
            checked={display.backgrounds}
            onCheckedChange={(backgrounds) => set({ backgrounds })}
          />
          <div className="flex flex-col gap-1.5 pt-2">
            <span>Change markers</span>
            <ToggleGroup
              variant="outline"
              size="sm"
              spacing={0}
              value={[display.indicators]}
              onValueChange={([indicators]) => {
                if (indicators !== undefined) set({ indicators })
              }}
              aria-label="Change markers"
            >
              {indicatorStyles.map(({ value, label }) => (
                <ToggleGroupItem key={value} value={value} className="flex-1">
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </PopoverContent>
      </Popover>
      {tourOrder !== null && (
        <ToggleGroup
          aria-label="File order"
          variant="outline"
          size="sm"
          spacing={0}
          className="@lg/changes:ml-2"
          value={[tourOrder.current]}
          onValueChange={([chosen]) => {
            if (chosen !== undefined) tourOrder.onChange(chosen)
          }}
        >
          <ToggleGroupItem value="path" title="Path order">
            <FolderTree aria-hidden />
            <span className="@max-lg/changes:sr-only">Path</span>
          </ToggleGroupItem>
          <ToggleGroupItem value="tour" title="Tour order">
            <Route aria-hidden />
            <span className="@max-lg/changes:sr-only">Tour</span>
          </ToggleGroupItem>
        </ToggleGroup>
      )}
    </div>
  )
}
