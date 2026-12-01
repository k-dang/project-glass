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
  Rocket,
} from "lucide-react"
import { useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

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
          <button
            type="button"
            aria-label={props.label}
            className="shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        <Mark mark={props.mark} className={props.className} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <fieldset aria-label="Marks" className="grid grid-cols-4 gap-1">
          {LeadMark.literals.map((mark) => (
            <button
              key={mark}
              type="button"
              aria-label={leadMarks[mark].label}
              aria-pressed={mark === props.mark}
              className="rounded-md p-1 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent"
              onClick={() => {
                setOpen(false)
                props.onChange(mark)
              }}
            >
              <Mark mark={mark} className="size-6" />
            </button>
          ))}
        </fieldset>
      </PopoverContent>
    </Popover>
  )
}
