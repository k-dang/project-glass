import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { referenceText } from "@glass/contracts"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import { Atom, type AtomRegistry } from "effect/reactivity"
import { ArrowRight, Check, CornerDownRight } from "lucide-react"
import { useContext, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { useActions } from "./actions"
import { shownQuestionAtom } from "./answerDraft"
import { artifactViewAtom } from "./artifactView"
import { commandMenuOpenAtom } from "./CommandMenu"
import { focusWhenReady } from "./focusAnswer"
import { globalChat, globalChatOpenAtom, globalChatShowingAtom, Showing } from "./globalChat"
import { selectedInboxItemAtom } from "./inboxArea"
import { minimisedAtom, selectedRequestAtom } from "./leadRequests"
import {
  cursorAtom,
  followView,
  isQueued,
  type NextItem,
  nextItemsAtom,
  type Place,
  upcomingAtom,
  viewedKeyAtom,
} from "./next"
import { shortcutLabel } from "./shortcutLabel"
import { requestedPaneAtom } from "./sidePanelState"

interface Hint {
  readonly text: string
  readonly next?: boolean
  readonly lasts: number
}

const hintAtom = Atom.make<Hint | null>(null).pipe(Atom.keepAlive)

const landingAtom = Atom.make<AbortController | null>(null).pipe(Atom.keepAlive)

const isBusyElsewhere = (registry: AtomRegistry.AtomRegistry) => {
  const dialog = document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')

  if (!dialog) return false

  return (
    dialog.role === "alertdialog" ||
    !(
      registry.get(artifactViewAtom).open ||
      registry.get(globalChatOpenAtom) ||
      registry.get(commandMenuOpenAtom)
    )
  )
}

function useGoNext() {
  const registry = useContext(RegistryContext)
  const navigate = useNavigate()

  const showWaiting = (conversation: string) =>
    registry.update(shownQuestionAtom(conversation), (shown) => ({
      ...shown,
      open: true,
      held: false,
    }))

  const open = async (place: Place) => {
    registry.set(commandMenuOpenAtom, false)
    registry.set(globalChatOpenAtom, place.in === "globalChat")
    registry.set(globalChatShowingAtom, Showing.Current())
    registry.set(artifactViewAtom, null)

    switch (place.in) {
      case "inbox":
        registry.set(selectedInboxItemAtom, place.id)

        return navigate({ to: "/inbox" })
      case "checkIn":
        registry.set(selectedInboxItemAtom, place.id)

        return navigate({ to: "/inbox/check-ins/$checkInId", params: { checkInId: place.id } })
      case "thread":
        showWaiting(place.threadId)
        registry.set(requestedPaneAtom(place.threadId), "chat")

        return navigate({ to: "/threads/$threadId", params: { threadId: place.threadId } })
      case "queue":
        return navigate({ to: "/reviews/$owner/$repo/$number", params: place.ref })
      case "globalChat":
        showWaiting(globalChat.composerKey)

        return undefined
      case "lead":
        registry.set(selectedRequestAtom(place.leadId), place.card)
        registry.set(minimisedAtom(place.leadId), false)
        registry.set(requestedPaneAtom(place.leadId), "chat")
        await navigate({ to: "/threads/$threadId", params: { threadId: place.leadId } })

        if (place.plan !== null) registry.set(artifactViewAtom, place.plan)
    }
  }

  return async () => {
    if (isBusyElsewhere(registry)) return

    const items = registry.get(nextItemsAtom)
    const cursor = registry.get(cursorAtom)
    const next = registry.get(upcomingAtom)

    registry.get(landingAtom)?.abort()

    if (next === undefined) {
      registry.set(hintAtom, { text: "Nothing waiting on you", lasts: 2000 })

      return
    }

    registry.set(
      hintAtom,
      next.key === cursor?.key ? { text: "Only this one left", lasts: 2000 } : null,
    )
    registry.set(cursorAtom, { key: next.key, order: items.map(({ key }) => key) })

    const landing = new AbortController()

    landing.signal.addEventListener("abort", () => {
      if (registry.get(landingAtom) === landing) registry.set(landingAtom, null)
    })
    registry.set(landingAtom, landing)

    await open(next.place)

    if (!landing.signal.aborted) focusWhenReady(registry, next.place, landing)
  }
}

function useNext() {
  const registry = useContext(RegistryContext)
  const goNext = useGoNext()
  const path = useRouterState({ select: (state) => state.location.pathname })
  const items = useAtomValue(nextItemsAtom)
  const viewed = useAtomValue(viewedKeyAtom(path))
  const landing = useAtomValue(landingAtom)
  const before = useRef({ path, items, viewed })

  useEffect(() => {
    const was = before.current
    before.current = { path, items, viewed }

    if (landing !== null) return

    const { cursor, answered } = followView(was, before.current, registry.get(cursorAtom))
    registry.set(cursorAtom, cursor)

    if (answered)
      registry.set(hintAtom, { text: "Nothing else waiting on you", next: true, lasts: 6000 })
  }, [registry, path, items, viewed, landing])

  useEffect(() => () => registry.get(landingAtom)?.abort(), [registry])

  useActions([
    {
      id: "next-waiting",
      title: "Go to the next thing waiting on you",
      group: "Go to",
      icon: CornerDownRight,
      shortcut: { key: ".", mod: true, allowInEditable: true, allowInDialog: true },
      run: () => void goNext(),
    },
  ])

  return { goNext, items }
}

const nameOf = ({ title, from, place }: NextItem) =>
  place.in === "queue"
    ? `Queue: ${referenceText(place.ref)} ${title}`
    : [from, title].filter((part) => part !== null).join(": ")

export function NextHint() {
  const registry = useContext(RegistryContext)
  const { goNext, items } = useNext()
  const hint = useAtomValue(hintAtom)
  const upcoming = useAtomValue(upcomingAtom)
  const [last, setLast] = useState(hint)

  if (hint !== null && hint !== last) setLast(hint)

  useEffect(() => {
    if (hint === null) return undefined

    const timer = setTimeout(() => registry.set(hintAtom, null), hint.lasts)

    return () => clearTimeout(timer)
  }, [registry, hint])

  const next = last?.next === true ? upcoming : undefined
  const asking = items.filter((item) => !isQueued(item)).length

  return (
    <output
      data-shown={hint !== null || undefined}
      inert={hint === null}
      className="pointer-events-none fixed top-2 left-1/2 z-60 -translate-x-1/2 -translate-y-1 opacity-0 transition-[opacity,translate] duration-120 ease-out data-shown:translate-y-0 data-shown:opacity-100 data-shown:duration-180 motion-reduce:translate-y-0"
    >
      {next === undefined ? (
        <p className="flex items-center gap-1.5 rounded-full border bg-popover px-3 py-1.5 text-xs text-muted-foreground shadow-md">
          {last?.next === true && <Check aria-hidden className="size-3.5" />}
          {last?.text}
        </p>
      ) : (
        <Button
          variant="bare"
          className="pointer-events-auto [app-region:no-drag] flex max-w-md items-center gap-2 rounded-full border bg-popover py-1 pr-1.5 pl-3 text-xs text-muted-foreground shadow-md transition-[scale,color] duration-120 ease-out outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97]"
          onClick={() => void goNext()}
        >
          <ArrowRight aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate text-foreground">{nameOf(next)}</span>
          {asking > 1 && <span className="shrink-0 tabular-nums">{asking} waiting</span>}
          <Kbd aria-hidden>{shortcutLabel(".")}</Kbd>
        </Button>
      )}
    </output>
  )
}
