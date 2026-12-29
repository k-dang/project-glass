import { LeadMark } from "@glass/contracts"
import { cn } from "cn"
import {
  Anchor,
  Bird,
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

const leadMarks: Record<
  LeadMark,
  { readonly label: string; readonly icon: LucideIcon; readonly tone: string }
> = {
  compass: { label: "Compass", icon: Compass, tone: "bg-violet-500" },
  anchor: { label: "Anchor", icon: Anchor, tone: "bg-teal-500" },
  flame: { label: "Flame", icon: Flame, tone: "bg-orange-500" },
  leaf: { label: "Leaf", icon: Leaf, tone: "bg-emerald-500" },
  mountain: { label: "Mountain", icon: Mountain, tone: "bg-sky-500" },
  rocket: { label: "Rocket", icon: Rocket, tone: "bg-rose-500" },
  gem: { label: "Gem", icon: Gem, tone: "bg-indigo-500" },
  bird: { label: "Bird", icon: Bird, tone: "bg-amber-500" },
}

export function Mark(props: { mark: LeadMark; className?: string | undefined }) {
  const { icon: Icon, tone } = leadMarks[props.mark]

  return (
    <span
      aria-hidden
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-md text-white",
        tone,
        props.className,
      )}
    >
      <Icon className="size-3" />
    </span>
  )
}

export function MarkPicker(props: {
  mark: LeadMark
  label: string
  onChange: (mark: LeadMark) => void
  className?: string
}) {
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
        <Mark mark={props.mark} className={props.className} />
        <span
          aria-hidden
          className={cn(
            "absolute inset-0 flex items-center justify-center rounded-md bg-linear-to-b from-black/35 to-black/35 text-white opacity-0 transition-opacity duration-150 ease-out group-hover/mark:opacity-100 group-focus-visible/mark:opacity-100 group-data-open/mark:opacity-100 motion-reduce:transition-none",
            leadMarks[props.mark].tone,
          )}
        >
          <Pencil className="size-3/5" />
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <ToggleGroup<LeadMark>
          aria-label="Marks"
          variant="bare"
          value={[props.mark]}
          onValueChange={([mark]) => {
            if (mark !== undefined) props.onChange(mark)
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
              <Mark mark={mark} className="size-6" />
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  )
}
