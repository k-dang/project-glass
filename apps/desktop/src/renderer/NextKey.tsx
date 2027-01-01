import { RegistryContext, useAtomValue } from "@effect/atom-react"
import {
  decisionSummary,
  type NeedsYouItem,
  type PullRequestRef,
  referenceKey,
  referenceText,
  type Thread,
} from "@glass/contracts"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Option, Predicate } from "effect"
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity"
import { ArrowRight, Check, CornerDownRight } from "lucide-react"
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { TooltipHint } from "@/components/ui/tooltip"
import { useActions } from "./actions"
import { artifactViewAtom } from "./artifactView"
import { commandMenuOpenAtom } from "./CommandMenu"
import { mountedComposersAtom } from "./composer"
import { focusAnswer } from "./DecisionQuestions"
import { globalChatOpenAtom } from "./globalChat"
import { selectedItemAtom } from "./Inbox"
import { watchedInboxAtom } from "./inboxArea"
import { titleOf } from "./inboxItem"
import { minimisedAtom, selectedRequestAtom } from "./leadRequests"
import { isAboutNoThread, needsYouItemsAtom } from "./needsYou"
import { savedQueueAtom } from "./queue"
import { shortcutLabel } from "./shortcutLabel"
import { standingsAtom } from "./standing"
import { threadsAtom } from "./threadsArea"

type Place =
  | { readonly in: "inbox"; readonly id: string }
  | { readonly in: "checkIn"; readonly id: string }
  | {
      readonly in: "lead"
      readonly leadId: string
      readonly card: string
      readonly button: boolean
    }
  | { readonly in: "plan"; readonly leadId: string; readonly card: string; readonly of: string }
  | { readonly in: "thread"; readonly threadId: string; readonly request: string | null }
  | { readonly in: "globalChat" }
  | { readonly in: "queue"; readonly ref: PullRequestRef }

interface NextItem {
  readonly key: string
  readonly title: string
  readonly from: string | null
  readonly place: Place
  readonly clearsWhenSeen?: true
}

const nothing: ReadonlyArray<never> = []

const leadItemsOf = (
  threads: ReadonlyArray<Thread>,
  item: NeedsYouItem,
): ReadonlyArray<NextItem> => {
  const byId = (id: string | null | undefined) => threads.find((thread) => thread.id === id)

  if (Predicate.isTagged(item, "GlobalChat"))
    return [
      { key: "global-chat", title: "Question", from: "Global chat", place: { in: "globalChat" } },
    ]

  if (Predicate.isTagged(item, "LeadQuestion")) {
    const { id, leadId, name, question } = item
    const card = `thread-${id}`
    const plan = question.planDoc !== undefined

    return [
      {
        key: card,
        title: isAboutNoThread(item) ? decisionSummary(question.decision) : name,
        from: byId(leadId)?.name ?? null,
        place: plan
          ? { in: "plan", leadId, card, of: id }
          : { in: "lead", leadId, card, button: false },
      },
    ]
  }

  if (!Predicate.isTagged(item, "Thread")) return []

  const { thread, requests } = item
  const started = thread.sideChat === null ? thread : byId(thread.sideChat.of)
  const lead = byId(started?.startedBy)

  if (requests.length > 0 && lead !== undefined && lead.lead !== null)
    return requests.map((part) => {
      const card = `request-${thread.id}-${part.requestId}`

      return {
        key: card,
        title: thread.name,
        from: lead.name,
        place: {
          in: "lead",
          leadId: lead.id,
          card,
          button: Predicate.isTagged(part, "PermissionRequest"),
        },
      }
    })

  return [
    {
      key: `ask-${thread.id}`,
      title: thread.name,
      from: requests.length === 0 ? "Didn't finish" : null,
      place: { in: "thread", threadId: thread.id, request: requests[0]?.requestId ?? null },
      ...(requests.length === 0 && { clearsWhenSeen: true }),
    },
  ]
}

const nextItemsAtom = Atom.make((get): ReadonlyArray<NextItem> => {
  const inbox = Option.getOrElse(AsyncResult.value(get(watchedInboxAtom)), () => nothing)
  const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => nothing)
  const queue = Option.getOrElse(AsyncResult.value(get(savedQueueAtom)), () => nothing)
  const standingOf = get(standingsAtom)

  const blocking = inbox.flatMap((item): ReadonlyArray<NextItem> =>
    "blocking" in item && item.blocking
      ? [
          {
            key: `inbox-${item.id}`,
            title: titleOf(item),
            from: item.askedBy,
            place: { in: Predicate.isTagged(item, "CheckIn") ? "checkIn" : "inbox", id: item.id },
          },
        ]
      : [],
  )

  const asks = get(needsYouItemsAtom).flatMap((item) => leadItemsOf(threads, item))

  const asking = new Set(
    asks.flatMap(({ place }) => {
      if (place.in === "thread") return [place.threadId]

      return "leadId" in place ? [place.leadId] : []
    }),
  )

  const replies = threads
    .flatMap((thread) => {
      const standing = standingOf(thread.id)

      return thread.lead !== null &&
        !asking.has(thread.id) &&
        (Predicate.isTagged(standing, "Idle") || Predicate.isTagged(standing, "Backgrounded")) &&
        standing.unseen &&
        standing.ended !== null
        ? [{ thread, at: DateTime.toEpochMillis(standing.ended.at) }]
        : []
    })
    .toSorted((one, other) => one.at - other.at)
    .map(({ thread }): NextItem => ({
      key: `reply-${thread.id}`,
      title: "Unread reply",
      from: thread.name,
      place: { in: "thread", threadId: thread.id, request: null },
      clearsWhenSeen: true,
    }))

  return [
    ...blocking,
    ...asks,
    ...replies,
    ...queue.map(({ pullRequest }): NextItem => ({
      key: `queue-${referenceKey(pullRequest.ref)}`,
      title: pullRequest.title,
      from: "Queue",
      place: { in: "queue", ref: pullRequest.ref },
    })),
  ]
})

const isQueued = ({ place }: NextItem) => place.in === "queue"

interface Cursor {
  readonly key: string
  readonly order: ReadonlyArray<string>
}

const cursorAtom = Atom.make<Cursor | null>(null).pipe(Atom.keepAlive)

const itemAfter = (items: ReadonlyArray<NextItem>, cursor: Cursor | null): NextItem | undefined => {
  if (cursor === null) return items[0]

  const at = items.findIndex(({ key }) => key === cursor.key)

  if (at !== -1) return items[(at + 1) % items.length]

  const following = cursor.order.slice(cursor.order.indexOf(cursor.key) + 1)

  return following.flatMap((key) => items.filter((item) => item.key === key))[0] ?? items[0]
}

const upcomingAtom = Atom.make((get) => itemAfter(get(nextItemsAtom), get(cursorAtom)))

const viewedKeyAtom = Atom.family((path: string) =>
  Atom.make((get): string | null => {
    const items = get(nextItemsAtom)
    const has = (key: string) => items.some((item) => item.key === key)
    const artifact = get(artifactViewAtom)

    if (get(globalChatOpenAtom) && has("global-chat")) return "global-chat"

    if (artifact.open && artifact.shown?.artifact.kind === "decision") {
      const key = `thread-${artifact.shown.artifact.of}`

      if (has(key)) return key
    }

    const selected = get(selectedItemAtom)

    const at = ({ key, place }: NextItem) => {
      if (place.in === "inbox") return path === "/inbox" && place.id === selected

      if (place.in === "checkIn") return path === `/inbox/check-ins/${place.id}`

      if (place.in === "queue")
        return path === `/reviews/${place.ref.owner}/${place.ref.repo}/${place.ref.number}`

      if (place.in === "thread") return path === `/threads/${place.threadId}`

      return (
        place.in !== "globalChat" &&
        path === `/threads/${place.leadId}` &&
        get(selectedRequestAtom(place.leadId)) === key
      )
    }

    return items.find(at)?.key ?? null
  }),
)

const VARIATIONS = [
  { id: "key", name: "A · Just the key" },
  { id: "control", name: "B · Next control" },
  { id: "hint", name: "C · Hint after an answer" },
] as const

type Variation = (typeof VARIATIONS)[number]["id"]

const VARIATION_KEY = "glass.nextKeyVariation"

const variationAtom = Atom.writable(
  (): Variation =>
    VARIATIONS.find(({ id }) => id === localStorage.getItem(VARIATION_KEY))?.id ?? "key",
  (ctx, next: Variation) => {
    localStorage.setItem(VARIATION_KEY, next)
    ctx.setSelf(next)
  },
).pipe(Atom.keepAlive)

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

const answerField = (within: HTMLElement | undefined) => {
  if (within === undefined) return false

  within.querySelector<HTMLElement>('button[aria-label="Show the question"]')?.click()

  const multiple = within.querySelector<HTMLElement>("[role=checkbox]")

  if (multiple !== null) multiple.focus({ preventScroll: true })
  else focusAnswer(within)

  return within.contains(document.activeElement)
}

const answerButton = (within: HTMLElement | undefined) => {
  const button = [...(within?.querySelectorAll("button") ?? [])].find(
    ({ textContent, disabled }) => textContent === "Deny" && !disabled,
  )

  button?.focus()

  return button !== undefined
}

// oxlint-disable-next-line typescript/consistent-return
const focusIn = (registry: AtomRegistry.AtomRegistry, place: Place): boolean => {
  switch (place.in) {
    case "inbox":
      return answerField(shownElement(`[data-answers="${place.id}"]`))
    case "checkIn":
      return answerField(shownElement('main[aria-label="Check-in"]'))
    case "lead": {
      const card = shownElement(`[data-answers="${place.card}"]`)

      return place.button ? answerButton(card) : answerField(card)
    }

    case "plan":
      return answerField(shownElement("[role=dialog] article fieldset"))
    case "globalChat":
      return answerField(shownElement("[role=dialog] [data-slot=question-dock]"))
    case "queue":
      return true
    case "thread": {
      if (place.request !== null)
        return (
          answerField(shownElement(`[data-answers="${place.request}"]`)) ||
          answerButton(shownElement(`[data-request-id="${place.request}"]`))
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
        registry.set(selectedItemAtom, place.id)

        return navigate({ to: "/inbox" })
      case "checkIn":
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

export function useNextKey() {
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
    const stayed = was.path === path

    if (left !== undefined && stayed) {
      if (registry.get(variationAtom) === "hint" && !left.clearsWhenSeen && !isQueued(left))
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

  const show = ({ id, name }: (typeof VARIATIONS)[number]) => {
    registry.set(variationAtom, id)
    registry.set(hintAtom, { text: name, lasts: 2000 })
  }

  const cycle = () => {
    const at = VARIATIONS.findIndex(({ id }) => id === registry.get(variationAtom))
    const next = VARIATIONS[(at + 1) % VARIATIONS.length]

    if (next !== undefined) show(next)
  }

  useActions([
    {
      id: "next-waiting",
      title: "Next thing waiting on you",
      group: "Go to",
      icon: CornerDownRight,
      shortcut: { key: ".", mod: true, allowInEditable: true, allowInDialog: true },
      run: () => void goNext(),
    },
    {
      id: "next-variation",
      title: "Next key: switch variation",
      group: "Glass",
      shortcut: {
        key: [",", "<"],
        mod: true,
        shift: true,
        allowInEditable: true,
        allowInDialog: true,
      },
      run: cycle,
    },
    ...VARIATIONS.map((variation) => ({
      id: `next-variation-${variation.id}`,
      title: `Next key: ${variation.name}`,
      group: "Glass" as const,
      run: () => show(variation),
    })),
  ])
}

const nameOf = ({ title, from, place }: NextItem) =>
  place.in === "queue"
    ? `Queue: ${referenceText(place.ref)} ${title}`
    : [from, title].filter((part) => part !== null).join(": ")

export function NextControl() {
  const goNext = useGoNext()
  const variation = useAtomValue(variationAtom)
  const items = useAtomValue(nextItemsAtom)
  const upcoming = useAtomValue(upcomingAtom)

  if (variation !== "control") return null

  const asking = items.filter((item) => !isQueued(item)).length
  const waiting = asking > 0 ? asking : items.length > 0 ? "Queue" : null

  return (
    <TooltipHint
      content={upcoming === undefined ? "Nothing waiting on you" : nameOf(upcoming)}
      shortcut={shortcutLabel(".")}
      side="bottom"
    >
      <Button
        variant="ghost"
        size="sm"
        aria-keyshortcuts="Meta+. Control+."
        disabled={upcoming === undefined}
        focusableWhenDisabled
        className="ml-1 shrink-0 gap-1 px-2 text-xs text-muted-foreground tabular-nums hover:text-foreground"
        onClick={() => void goNext()}
      >
        Next
        {waiting !== null && (
          <>
            <span aria-hidden>·</span>
            <span className={cn(asking > 0 && "text-foreground")}>{waiting}</span>
          </>
        )}
      </Button>
    </TooltipHint>
  )
}

const useHintPlace = (hint: Hint | null) => {
  const [place, setPlace] = useState({ left: 0, bottom: 0 })

  useLayoutEffect(() => {
    if (hint === null) return undefined

    const measure = () => {
      const chat = shownElement("[data-thread-chat]")
      const above = chat?.lastElementChild
      const area = (chat ?? document.querySelector("main"))?.getBoundingClientRect()

      if (area === undefined) return

      const top = above?.getBoundingClientRect().top ?? area.bottom - 12
      setPlace({ left: area.left + area.width / 2, bottom: window.innerHeight - top + 12 })
    }

    measure()
    const settling = setInterval(measure, 100)

    return () => clearInterval(settling)
  }, [hint])

  return place
}

export function NextHint() {
  const registry = useContext(RegistryContext)
  const goNext = useGoNext()
  const hint = useAtomValue(hintAtom)
  const items = useAtomValue(nextItemsAtom)
  const upcoming = useAtomValue(upcomingAtom)
  const place = useHintPlace(hint)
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
      style={place}
      className="pointer-events-none fixed z-60 -translate-x-1/2 translate-y-1 opacity-0 transition-[opacity,translate] duration-120 ease-out data-shown:translate-y-0 data-shown:opacity-100 data-shown:duration-180 motion-reduce:translate-y-0"
    >
      {next === undefined ? (
        <p className="flex items-center gap-1.5 rounded-full border bg-popover px-3 py-1.5 text-xs text-muted-foreground shadow-md">
          {last?.next === true && <Check aria-hidden className="size-3.5" />}
          {last?.text}
        </p>
      ) : (
        <Button
          variant="bare"
          className="pointer-events-auto flex max-w-md items-center gap-2 rounded-full border bg-popover py-1 pr-1.5 pl-3 text-xs text-muted-foreground shadow-md transition-[scale,color] duration-120 ease-out outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97]"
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
