import { useAtomValue } from "@effect/atom-react"
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field"
import { cn } from "cn"
import { Check } from "lucide-react"
import { type ComponentProps, type ReactNode, useId, useState } from "react"
import { ProblemAlert } from "./ProblemAlert"
import { savesAtom } from "./savedSetting"
import {
  type SettingId,
  settings,
  type SettingsSectionId,
  settingsSections,
} from "./settingsSections"
import { useSoughtSetting } from "./soughtSetting"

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
  setting?: SettingId
  title?: string
  description?: string
  children: ReactNode
}) {
  const id = useId()
  const sought = useSoughtSetting<HTMLElement>(props.setting)
  const title = props.setting === undefined ? props.title : settings[props.setting].label
  const rows = <div className="divide-y rounded-xl border bg-card px-4">{props.children}</div>

  if (title === undefined) return rows

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3" {...sought}>
      <div className="flex flex-col gap-0.5">
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
        {props.description !== undefined && (
          <p className="text-sm text-pretty text-muted-foreground">{props.description}</p>
        )}
      </div>
      {rows}
    </section>
  )
}

type RowName =
  | { readonly setting: SettingId; readonly icon?: ReactNode; readonly label?: undefined }
  | { readonly label: ReactNode; readonly icon?: undefined; readonly setting?: undefined }

interface RowProps {
  readonly description?: ReactNode
  readonly wide?: boolean
  readonly children: ReactNode
  readonly below?: ReactNode
}

const rowLabel = "flex items-center gap-2 leading-5 font-medium break-words"

const rowDescription = "text-pretty break-words text-muted-foreground"

function RowLayout({
  label,
  description,
  wide = false,
  children,
  below,
}: RowProps & { label: ReactNode }) {
  return (
    <>
      <div
        className={cn(
          "flex gap-x-6 gap-y-2.5",
          wide
            ? "flex-col @lg:flex-row @lg:items-center @lg:justify-between"
            : "items-center justify-between",
        )}
      >
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          {label}
          {description}
        </div>
        <div
          className={cn(
            "flex items-center gap-2",
            wide ? "min-w-0 @lg:w-1/2 @lg:shrink-0 @lg:justify-end" : "shrink-0",
          )}
        >
          {children}
        </div>
      </div>
      {below}
    </>
  )
}

const nameOf = ({ setting, icon, label }: RowName) =>
  setting === undefined ? (
    label
  ) : (
    <>
      {icon}
      {settings[setting].label}
    </>
  )

const row = "flex flex-col gap-2.5 py-3.5"

export function SettingRow({
  description,
  descriptionId,
  ...props
}: Omit<RowProps, "below"> & RowName & { descriptionId?: string }) {
  const sought = useSoughtSetting<HTMLDivElement>(props.setting)

  return (
    <div className={row} {...sought}>
      <RowLayout
        {...props}
        label={<span className={rowLabel}>{nameOf(props)}</span>}
        description={
          description !== undefined && (
            <div id={descriptionId} className={rowDescription}>
              {description}
            </div>
          )
        }
      />
    </div>
  )
}

export function SettingField({ description, ...props }: RowProps & RowName) {
  const sought = useSoughtSetting<HTMLDivElement>(props.setting)

  return (
    <Field className={row} {...sought}>
      <RowLayout
        {...props}
        label={<FieldLabel className={cn(rowLabel, "select-none")}>{nameOf(props)}</FieldLabel>}
        description={
          description !== undefined && (
            <FieldDescription className={rowDescription}>{description}</FieldDescription>
          )
        }
      />
    </Field>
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
