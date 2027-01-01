import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { referenceText } from "@glass/contracts"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import { Atom, type AtomRegistry } from "effect/reactivity"
import { ArrowRight, Check, CornerDownRight } from "lucide-react"
import { useContext, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { useActions } from "./actions"
import { artifactViewAtom } from "./artifactView"
import { commandMenuOpenAtom } from "./CommandMenu"
import { mountedComposersAtom } from "./composer"
import { focusAnswer } from "./DecisionQuestions"
import { globalChatOpenAtom } from "./globalChat"
import { selectedInboxItemAtom } from "./inboxArea"
import { minimisedAtom, selectedRequestAtom } from "./leadRequests"
import {
  cursorAtom,
  isQueued,
  itemAfter,
  type NextItem,
  nextItemsAtom,
  type Place,
  upcomingAtom,
  viewedKeyAtom,
} from "./next"
import { shortcutLabel } from "./shortcutLabel"

interface Hint {
  readonly text: string
  readonly next?: boolean
  readonly lasts: number
}

const hintAtom = Atom.make<Hint | null>(null).pipe(Atom.keepAlive)

const isShown = (element: Element) =>
  element.closest("[inert]") === null && element.checkVisibility()

const shownElement = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(isShown)

const focusAnswerIn = (within: HTMLElement | undefined) => {
  if (within === undefined) return false

  within.querySelector<HTMLElement>('button[aria-label="Show the question"]')?.click()
  focusAnswer(within)

  return within.contains(document.activeElement)
}

// oxlint-disable-next-line typescript/consistent-return
const focusIn = (registry: AtomRegistry.AtomRegistry, place: Place): boolean => {
  switch (place.in) {
    case "inbox":
    case "checkIn":
      return focusAnswerIn(shownElement(`[data-answers="${place.id}"]`))
    case "lead":
      return focusAnswerIn(shownElement(`[data-answers="${place.card}"]`))
    case "plan":
      return focusAnswerIn(shownElement("[role=dialog] article fieldset"))
    case "globalChat":
      return focusAnswerIn(shownElement("[role=dialog] [data-slot=question-dock]"))
    case "queue":
      return true
    case "thread": {
      if (place.request !== null)
        return (
          focusAnswerIn(shownElement(`[data-answers="${place.request}"]`)) ||
          focusAnswerIn(shownElement(`[data-request-id="${place.request}"]`))
        )

      const composer = registry
        .get(mountedComposersAtom(place.threadId))
        .findLast(({ element }) => isShown(element))

      composer?.focus()

      return composer !== undefined
    }
  }
}

const FIND_MS = 8000

const SETTLE_MS = 350

const isModifier = ({ key }: KeyboardEvent) => ["Control", "Meta", "Shift", "Alt"].includes(key)

const focusWhenReady = (registry: AtomRegistry.AtomRegistry, place: Place, done: () => void) => {
  const started = performance.now()
  let landed: { readonly on: Element | null; readonly at: number } | null = null
  let frame = 0

  const stop = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener("keydown", onKey, { capture: true })
    window.removeEventListener("pointerdown", stop, { capture: true })
    done()
  }

  const onKey = (event: KeyboardEvent) => {
    if (!isModifier(event) && landed !== null) stop()
  }

  const check = () => {
    const now = performance.now()

    if (landed === null || document.activeElement !== landed.on) {
      if (focusIn(registry, place)) landed = { on: document.activeElement, at: landed?.at ?? now }
    }

    if (now - (landed?.at ?? started) > (landed === null ? FIND_MS : SETTLE_MS)) stop()
    else frame = requestAnimationFrame(check)
  }

  window.addEventListener("keydown", onKey, { capture: true })
  window.addEventListener("pointerdown", stop, { capture: true })
  frame = requestAnimationFrame(check)

  return stop
}

const landingAtom = Atom.make<{ readonly stop: () => void } | null>(null).pipe(Atom.keepAlive)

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

  const open = async (place: Place) => {
    registry.set(commandMenuOpenAtom, false)
    registry.set(globalChatOpenAtom, place.in === "globalChat")
    registry.set(artifactViewAtom, null)

    switch (place.in) {
      case "inbox":
        registry.set(selectedInboxItemAtom, place.id)

        return navigate({ to: "/inbox" })
      case "checkIn":
        registry.set(selectedInboxItemAtom, place.id)

        return navigate({ to: "/inbox/check-ins/$checkInId", params: { checkInId: place.id } })
      case "thread":
        return navigate({ to: "/threads/$threadId", params: { threadId: place.threadId } })
      case "queue":
        return navigate({ to: "/reviews/$owner/$repo/$number", params: place.ref })
      case "globalChat":
        return undefined
      case "lead":
      case "plan":
        registry.set(selectedRequestAtom(place.leadId), place.card)
        registry.set(minimisedAtom(place.leadId), false)
        await navigate({ to: "/threads/$threadId", params: { threadId: place.leadId } })

        if (place.in === "plan")
          registry.set(artifactViewAtom, {
            threadId: place.of,
            artifact: { kind: "decision", of: place.of },
          })
    }
  }

  return async () => {
    if (isBusyElsewhere(registry)) return

    const items = registry.get(nextItemsAtom)
    const cursor = registry.get(cursorAtom)
    const next = itemAfter(items, cursor)

    registry.get(landingAtom)?.stop()

    if (next === undefined) {
      registry.set(hintAtom, { text: "Nothing waiting on you", lasts: 2000 })

      return
    }

    registry.set(
      hintAtom,
      next.key === cursor?.key ? { text: "Only this one left", lasts: 2000 } : null,
    )
    registry.set(cursorAtom, { key: next.key, order: items.map(({ key }) => key) })

    const landing = { stop: () => {} }

    const finish = () => {
      if (registry.get(landingAtom) === landing) registry.set(landingAtom, null)
    }

    landing.stop = finish
    registry.set(landingAtom, landing)

    await open(next.place)

    if (registry.get(landingAtom) !== landing) return

    landing.stop = focusWhenReady(registry, next.place, finish)
  }
}

export function useNext() {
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

    const cursor = registry.get(cursorAtom)
    const isListed = (key: string | undefined) => items.some((item) => item.key === key)
    const left = was.items.find(({ key }) => key === cursor?.key && !isListed(key))
    const backFromCheckIn = was.path.startsWith("/inbox/check-ins/") && path === "/inbox"
    const stayed = was.path === path || backFromCheckIn

    if (left !== undefined && stayed) {
      if (!left.clearsWhenSeen && !isQueued(left))
        registry.set(hintAtom, { text: "Nothing else waiting on you", next: true, lasts: 6000 })
    } else if (viewed !== was.viewed || !stayed) {
      const justArrived = stayed && !was.items.some(({ key }) => key === viewed)

      if (viewed !== null && !justArrived) registry.set(cursorAtom, { key: viewed, order: [] })
      else if (!stayed) registry.set(cursorAtom, null)
    }

    const now = registry.get(cursorAtom)

    if (now !== null && isListed(now.key))
      registry.set(cursorAtom, { key: now.key, order: items.map(({ key }) => key) })
  }, [registry, path, items, viewed, landing])

  useEffect(() => () => registry.get(landingAtom)?.stop(), [registry])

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
}

const nameOf = ({ title, from, place }: NextItem) =>
  place.in === "queue"
    ? `Queue: ${referenceText(place.ref)} ${title}`
    : [from, title].filter((part) => part !== null).join(": ")

export function NextHint() {
  const registry = useContext(RegistryContext)
  const goNext = useGoNext()
  const hint = useAtomValue(hintAtom)
  const items = useAtomValue(nextItemsAtom)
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
