import { useAtomValue } from "@effect/atom-react"
import { type Highlights, isWebAddress, parsePullRequestReference } from "@glass/contracts"
import { cn } from "cn"
import { Equal, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { FileText, GitPullRequest, Globe, Image, type LucideIcon } from "lucide-react"
import { type ReactNode, useEffect, useEffectEvent, useRef } from "react"
import { Button } from "@/components/ui/button"
import { watchBackend } from "./backend"
import { fileName, folderOf } from "./fileName"
import { SidePanel, threadPaneWidthAtom } from "./SidePanel"
import { isHtmlFile } from "./ThreadFiles"
import { actionRow } from "./ThreadFrame"
import { useOpenLink } from "./Visualization"

const none: Highlights = { pinned: [], files: [] }

const watchedHighlightsAtom = Atom.family((threadId: string) =>
  watchBackend((backend) => backend.WatchHighlights({ threadId })),
)

const highlightsAtom = Atom.family((threadId: string) =>
  Atom.map(watchedHighlightsAtom(threadId), (result) =>
    Option.getOrElse(AsyncResult.value(result), () => none),
  ).pipe(Atom.withEquality(Equal.equals)),
)

export const useHighlights = (threadId: string) => useAtomValue(highlightsAtom(threadId))

export const highlightCount = ({ pinned, files }: Highlights) => pinned.length + files.length

const fileIcon = (path: string) =>
  isHtmlFile(path) ? Globe : /\.(?:png|jpe?g|gif|webp|svg)$/i.test(path) ? Image : FileText

const placeOf = (target: string) => {
  if (!isWebAddress(target)) return { icon: fileIcon(target), shown: target }

  const { host, pathname } = new URL(target)

  return {
    icon: parsePullRequestReference(target) === null ? Globe : GitPullRequest,
    shown: `${host}${pathname === "/" ? "" : pathname}`,
  }
}

function Row(props: {
  icon: LucideIcon
  title: string
  note?: string
  place: string
  onOpen: () => void
}) {
  const { icon: Icon } = props

  return (
    <li>
      <Button
        variant="bare"
        onClick={props.onOpen}
        className={cn(actionRow, "flex w-full items-start gap-3 rounded-md px-3 py-2 text-sm")}
      >
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium break-words">{props.title}</span>
          {props.note !== undefined && <span className="block break-words">{props.note}</span>}
          {props.place !== "" && (
            <span className="block truncate text-xs text-muted-foreground">{props.place}</span>
          )}
        </span>
      </Button>
    </li>
  )
}

function Section(props: { label: string; children: ReactNode }) {
  return (
    <section aria-label={props.label}>
      <h3 className="px-3 pb-1 text-xs text-muted-foreground">{props.label}</h3>
      <ul className="flex flex-col gap-0.5">{props.children}</ul>
    </section>
  )
}

export function HighlightsPane(props: {
  highlights: Highlights
  returnedFrom: string | null
  openFile: (path: string) => void
  onOpened: (key: string) => void
  onClose: () => void
}) {
  const { highlights } = props
  const openLink = useOpenLink()

  const openFile = (path: string) => {
    props.openFile(path)
    props.onOpened(path)
  }

  const openPage = (url: string) => {
    openLink(url)
    props.onOpened(url)
  }

  const keys = [...highlights.pinned.map(({ target }) => target), ...highlights.files]
  const list = useRef<HTMLDivElement>(null)

  const focusFirst = useEffectEvent(() => {
    const row = Math.max(0, keys.indexOf(props.returnedFrom ?? ""))
    list.current?.querySelectorAll("button")[row]?.focus()
  })

  useEffect(() => focusFirst(), [])

  return (
    <SidePanel
      name="Highlights"
      heading="Highlights"
      width={threadPaneWidthAtom}
      onClose={props.onClose}
    >
      <div ref={list} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3 py-4">
        {highlights.pinned.length > 0 && (
          <Section label="Pinned">
            {highlights.pinned.map(({ title, note, target }) => {
              const { icon, shown } = placeOf(target)

              return (
                <Row
                  key={target}
                  icon={icon}
                  title={title}
                  note={note}
                  place={shown}
                  onOpen={() => (isWebAddress(target) ? openPage(target) : openFile(target))}
                />
              )
            })}
          </Section>
        )}
        {highlights.files.length > 0 && (
          <Section label="Files it wrote">
            {highlights.files.map((path) => (
              <Row
                key={path}
                icon={fileIcon(path)}
                title={fileName(path)}
                place={folderOf(path)}
                onOpen={() => openFile(path)}
              />
            ))}
          </Section>
        )}
        {keys.length === 0 && (
          <p className="px-3 text-sm text-muted-foreground">Nothing here any more.</p>
        )}
      </div>
    </SidePanel>
  )
}
