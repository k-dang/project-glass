import { type Lead, type LeadChange, LeadColor, LeadMark } from "@glass/contracts"
import { cn } from "cn"
import {
  Anchor,
  Bird,
  Check,
  Compass,
  Flame,
  Gem,
  Leaf,
  type LucideIcon,
  Mountain,
  Pencil,
  Rocket,
} from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

const leadMarks: Record<LeadMark, { readonly label: string; readonly icon: LucideIcon }> = {
  compass: { label: "Compass", icon: Compass },
  anchor: { label: "Anchor", icon: Anchor },
  flame: { label: "Flame", icon: Flame },
  leaf: { label: "Leaf", icon: Leaf },
  mountain: { label: "Mountain", icon: Mountain },
  rocket: { label: "Rocket", icon: Rocket },
  gem: { label: "Gem", icon: Gem },
  bird: { label: "Bird", icon: Bird },
}

const leadColors: Record<
  LeadColor,
  { readonly label: string; readonly tone: string; readonly tint: string }
> = {
  violet: { label: "Violet", tone: "bg-violet-500", tint: "bg-violet-500/15" },
  teal: { label: "Teal", tone: "bg-teal-500", tint: "bg-teal-500/15" },
  orange: { label: "Orange", tone: "bg-orange-500", tint: "bg-orange-500/15" },
  emerald: { label: "Emerald", tone: "bg-emerald-500", tint: "bg-emerald-500/15" },
  sky: { label: "Sky", tone: "bg-sky-500", tint: "bg-sky-500/15" },
  rose: { label: "Rose", tone: "bg-rose-500", tint: "bg-rose-500/15" },
  indigo: { label: "Indigo", tone: "bg-indigo-500", tint: "bg-indigo-500/15" },
  amber: { label: "Amber", tone: "bg-amber-500", tint: "bg-amber-500/15" },
}

export const leadTint = ({ color }: Lead) => leadColors[color].tint

export function Mark(props: { lead: Lead; className?: string | undefined }) {
  const { icon: Icon } = leadMarks[props.lead.mark]

  return (
    <span
      aria-hidden
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-md text-white",
        leadColors[props.lead.color].tone,
        props.className,
      )}
    >
      <Icon className="size-3" />
    </span>
  )
}

export function MarkPicker(props: {
  lead: Lead
  label: string
  onChange: (change: LeadChange) => void
  className?: string
}) {
  const { lead, onChange } = props
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="bare"
            aria-label={props.label}
            className="group/mark relative shrink-0 cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        <Mark lead={lead} className={props.className} />
        <span
          aria-hidden
          className={cn(
            "absolute inset-0 flex items-center justify-center rounded-md bg-linear-to-b from-black/35 to-black/35 text-white opacity-0 transition-opacity duration-150 ease-out group-hover/mark:opacity-100 group-focus-visible/mark:opacity-100 group-data-open/mark:opacity-100 motion-reduce:transition-none",
            leadColors[lead.color].tone,
          )}
        >
          <Pencil className="size-3/5" />
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <ToggleGroup<LeadMark>
          aria-label="Marks"
          variant="bare"
          value={[lead.mark]}
          onValueChange={([mark]) => {
            if (mark !== undefined) onChange({ mark })
          }}
          className="grid grid-cols-4 gap-1"
        >
          {LeadMark.literals.map((mark) => (
            <ToggleGroupItem
              key={mark}
              value={mark}
              aria-label={leadMarks[mark].label}
              onClick={() => setOpen(false)}
              className="cursor-pointer rounded-md p-1 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent"
            >
              <Mark lead={{ ...lead, mark }} className="size-6" />
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="border-t" />
        <ToggleGroup<LeadColor>
          aria-label="Colors"
          variant="bare"
          value={[lead.color]}
          onValueChange={([color]) => {
            if (color !== undefined) onChange({ color })
          }}
          className="grid grid-cols-4 gap-1"
        >
          {LeadColor.literals.map((color) => (
            <ToggleGroupItem
              key={color}
              value={color}
              aria-label={leadColors[color].label}
              className="group/color flex size-8 cursor-pointer items-center justify-center rounded-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent"
            >
              <span
                aria-hidden
                className={cn(
                  "flex size-5 items-center justify-center rounded-full text-white",
                  leadColors[color].tone,
                )}
              >
                <Check className="size-3 opacity-0 group-aria-pressed/color:opacity-100" />
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  )
}
