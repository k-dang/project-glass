import {
  AppWindow,
  ArrowUpRight,
  Bot,
  Copy,
  FileDiff,
  Keyboard,
  type LucideIcon,
  Route,
  Search,
  XIcon,
} from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  createDialogController,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { refusedHeldEscape } from "./refusedHeldEscape"
import { useActions } from "./actions"

interface ShortcutGroup {
  readonly title: string
  readonly icon: LucideIcon
  readonly note: string
  readonly shortcuts: ReadonlyArray<{
    readonly label: string
    readonly keys: ReadonlyArray<string>
  }>
}

const groups: ReadonlyArray<ShortcutGroup> = [
  {
    title: "Anywhere",
    icon: AppWindow,
    note: "Work in every area of Glass. Shortcuts with ⌘ or Ctrl also work while typing, except Back and Forward.",
    shortcuts: [
      { label: "Dashboard", keys: ["Mod", "1"] },
      { label: "Inbox", keys: ["Mod", "2"] },
      { label: "Reviews", keys: ["Mod", "3"] },
      { label: "To-dos", keys: ["Mod", "4"] },
      { label: "Threads", keys: ["Mod", "5"] },
      { label: "Activity", keys: ["Mod", "6"] },
      { label: "Settings", keys: ["Mod", "7"] },
      { label: "Back", keys: ["Mod", "←"] },
      { label: "Forward", keys: ["Mod", "→"] },
      { label: "New Thread", keys: ["Mod", "N"] },
      { label: "Open or close the Global chat", keys: ["Mod", "J"] },
      { label: "Open the Command menu", keys: ["Mod", "K"] },
      { label: "Open a PR from the Command menu", keys: ["Mod", "L"] },
      { label: "Give feedback on Glass", keys: ["Mod", "Shift", "."] },
      { label: "Show keyboard shortcuts", keys: ["?"] },
    ],
  },
  {
    title: "Threads",
    icon: Bot,
    note: "In Threads. Panes need an open Thread; a New tab shows each pane's letter.",
    shortcuts: [
      { label: "Show or hide the Threads panel", keys: ["Mod", "B"] },
      { label: "Show or hide the side panel", keys: ["Mod", "D"] },
      { label: "Send a message, or queue it while the agent works", keys: ["Enter"] },
      { label: "Steer a working agent without Feedback notes", keys: ["Mod", "Enter"] },
      { label: "Start a new line in a message", keys: ["Shift", "Enter"] },
      { label: "Cite the selected text of a reply", keys: ["Mod", "Shift", "C"] },
      { label: "Delete the previous word in a message", keys: ["Ctrl", "W"] },
      { label: "Stash the message, or restore one when empty", keys: ["Mod", "S"] },
    ],
  },
  {
    title: "Workspace",
    icon: ArrowUpRight,
    note: "In a PR workspace. Queue commands work when this PR is in the Queue; Next PR needs another queued PR.",
    shortcuts: [
      { label: "Back to PRs", keys: ["Escape"] },
      { label: "Open Copy menu", keys: ["C"] },
      { label: "Open or close the Agent review", keys: ["Mod", "D"] },
      { label: "Remove from Queue & advance", keys: ["Mod", "]"] },
      { label: "Next queued PR", keys: ["Mod", "Shift", "]"] },
    ],
  },
  {
    title: "Copy",
    icon: Copy,
    note: "In a PR workspace, press C, then the next key. Escape closes the menu.",
    shortcuts: [
      { label: "PR link", keys: ["C", "then", "G"] },
      { label: "PR title", keys: ["C", "then", "T"] },
      { label: "PR branch name", keys: ["C", "then", "B"] },
      { label: "CLI checkout command", keys: ["C", "then", "C"] },
    ],
  },
  {
    title: "Changes",
    icon: FileDiff,
    note: "In Changes, in Path or Tour order.",
    shortcuts: [
      { label: "Toggle full screen", keys: ["F"] },
      { label: "Exit full screen", keys: ["Escape"] },
    ],
  },
  {
    title: "Tour",
    icon: Route,
    note: "In Changes, when it shows Tour order.",
    shortcuts: [
      { label: "Next Chapter", keys: ["]"] },
      { label: "Previous Chapter", keys: ["["] },
    ],
  },
]

export const shortcutsDialog = createDialogController()

export function ShortcutsDialog() {
  const [query, setQuery] = useState("")
  const search = useRef<HTMLInputElement>(null)
  const modifier = navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl"
  const term = query.trim().toLowerCase()
  const combination = term.replace(/[+\s]/g, "")

  const matches = groups.flatMap((group) => {
    const shortcuts = group.shortcuts.filter((shortcut) => {
      if (`${group.title} ${shortcut.label}`.toLowerCase().includes(term)) return true

      const keys = shortcut.keys.join("").toLowerCase()

      return ["ctrl", "control", "cmd", "command", "⌘"].some((mod) =>
        keys.replace("mod", mod).includes(combination),
      )
    })

    return shortcuts.length === 0 ? [] : [{ ...group, shortcuts }]
  })

  const count = matches.reduce((sum, group) => sum + group.shortcuts.length, 0)

  const keyLabel = (key: string) => {
    if (key === "Mod") return modifier

    return key === "Escape" ? "Esc" : key
  }

  useActions([
    {
      id: "keyboard-shortcuts",
      title: "Keyboard shortcuts",
      group: "Glass",
      icon: Keyboard,
      shortcut: { key: "?", shift: "any" },
      run: () => void shortcutsDialog.open(),
    },
  ])

  return (
    <Dialog
      controller={shortcutsDialog}
      onOpenChange={(next, details) => {
        if (!refusedHeldEscape(details) && next) setQuery("")
      }}
    >
      <DialogContent
        instant
        initialFocus={() => search.current}
        showCloseButton={false}
        className="top-[max(1rem,calc(50dvh-24rem))] flex max-h-[min(48rem,calc(100dvh-2rem))] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <header className="flex items-start justify-between gap-4 px-5 pt-5 pb-4">
          <DialogTitle className="text-sm">Keyboard shortcuts</DialogTitle>
          <DialogClose
            render={<Button variant="ghost" size="icon-sm" aria-label="Close shortcuts" />}
          >
            <XIcon aria-hidden />
          </DialogClose>
        </header>
        <div className="relative mx-5 mb-4">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={search}
            aria-label="Search keyboard shortcuts"
            placeholder="Search shortcuts…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="h-9 pl-9 text-sm"
          />
        </div>
        <section
          className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          aria-label="Shortcut reference"
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard scrolling.
          tabIndex={0}
        >
          {matches.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm font-medium">No matching shortcuts</p>
              <p className="mt-1 text-xs text-muted-foreground">Try “copy”, “Tour”, or “Ctrl”.</p>
              <Button
                variant="link"
                size="sm"
                className="mt-2 text-xs"
                onClick={() => {
                  setQuery("")
                  search.current?.focus()
                }}
              >
                Clear search
              </Button>
            </div>
          ) : (
            <div className={matches.length > 1 ? "space-y-6 sm:columns-2 sm:gap-7" : undefined}>
              {matches.map((group) => (
                <section key={group.title} aria-label={group.title} className="break-inside-avoid">
                  <h3 className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <group.icon className="size-3.5" aria-hidden />
                    {group.title}
                  </h3>
                  <ul>
                    {group.shortcuts.map((shortcut) => (
                      <li
                        key={shortcut.label}
                        className="flex min-h-9 items-center justify-between gap-3 py-1 text-xs"
                      >
                        <span>{shortcut.label}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          {shortcut.keys.map((key, index) =>
                            key === "then" || key === "or" ? (
                              <span key={index} className="text-2xs text-muted-foreground">
                                {key}
                              </span>
                            ) : (
                              <Kbd key={index} className="border border-border bg-muted/60">
                                {keyLabel(key)}
                              </Kbd>
                            ),
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-2xs leading-relaxed text-muted-foreground">
                    {group.note}
                  </p>
                </section>
              ))}
            </div>
          )}
        </section>
        <footer className="flex shrink-0 items-center justify-between gap-4 border-t bg-muted/30 px-5 py-3 text-2xs text-muted-foreground">
          <span>Letter shortcuts pause while typing.</span>
          <span className="flex shrink-0 items-center gap-1.5">
            <Kbd>?</Kbd> Show help
          </span>
        </footer>
        <output className="sr-only">{count} shortcuts shown</output>
      </DialogContent>
    </Dialog>
  )
}
