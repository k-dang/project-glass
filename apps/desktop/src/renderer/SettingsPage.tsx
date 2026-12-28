import { useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { Check } from "lucide-react"
import { type ComponentProps, type ReactNode, useId, useState } from "react"
import { Label } from "@/components/ui/label"
import { ProblemAlert } from "./ProblemAlert"
import { savesAtom } from "./savedSetting"
import { type SettingsSectionId, settingsSections } from "./settingsSections"

export function SettingsPage(props: {
  section: SettingsSectionId
  action?: ReactNode
  children: ReactNode
}) {
  const id = useId()
  const { title, description } = settingsSections[props.section]

  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b pr-3 pl-4">
        <h2 id={id} className="mr-auto truncate text-sm font-semibold">
          {title}
        </h2>
        <SavedNotice />
        {props.action}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="@container mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-6">
          <p className="text-sm text-pretty text-muted-foreground">{description}</p>
          {props.children}
        </div>
      </div>
    </section>
  )
}

function SavedNotice() {
  const saves = useAtomValue(savesAtom)
  const [savesBefore] = useState(saves)

  return (
    <output className="shrink-0 text-xs text-muted-foreground">
      {saves > savesBefore && (
        <span key={saves} className="saved-notice flex items-center gap-1">
          <Check className="size-3.5 text-added" aria-hidden />
          Saved
        </span>
      )}
    </output>
  )
}

export function SettingsGroup(props: {
  title?: string
  description?: string
  children: ReactNode
}) {
  const id = useId()
  const rows = <div className="divide-y rounded-xl border bg-card px-4">{props.children}</div>

  if (props.title === undefined) return rows

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h3 id={id} className="text-sm font-semibold">
          {props.title}
        </h3>
        {props.description !== undefined && (
          <p className="text-sm text-pretty text-muted-foreground">{props.description}</p>
        )}
      </div>
      {rows}
    </section>
  )
}

export function SettingRow(props: {
  label: ReactNode
  description?: ReactNode
  controlId?: string
  wide?: boolean
  children?: ReactNode
}) {
  const { controlId, wide = false } = props

  return (
    <div
      className={cn(
        "flex gap-x-6 gap-y-2.5 py-3.5",
        wide
          ? "flex-col @lg:flex-row @lg:items-center @lg:justify-between"
          : "items-center justify-between",
      )}
    >
      <div className="flex min-w-0 flex-col gap-1 text-sm">
        {controlId === undefined ? (
          <span className="font-medium break-words">{props.label}</span>
        ) : (
          <Label htmlFor={controlId} className="leading-5">
            {props.label}
          </Label>
        )}
        {props.description !== undefined && (
          <div
            id={controlId && `${controlId}-description`}
            className="text-pretty break-words text-muted-foreground"
          >
            {props.description}
          </div>
        )}
      </div>
      {props.children !== undefined && (
        <div
          className={cn(
            "flex items-center gap-2",
            wide ? "min-w-0 @lg:w-1/2 @lg:shrink-0 @lg:justify-end" : "shrink-0",
          )}
        >
          {props.children}
        </div>
      )}
    </div>
  )
}

export function SettingLoading(props: { children: ReactNode }) {
  return (
    <output aria-busy className="block py-3.5 text-sm text-muted-foreground">
      {props.children}
    </output>
  )
}

export function SettingAlert(props: ComponentProps<typeof ProblemAlert>) {
  return (
    <div className="py-3.5">
      <ProblemAlert {...props} />
    </div>
  )
}

export function SettingEmpty(props: { children: ReactNode }) {
  return <p className="py-3.5 text-sm text-muted-foreground">{props.children}</p>
}
