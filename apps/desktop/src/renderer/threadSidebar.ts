import { useAtomValue } from "@effect/atom-react"
import { settledThreadsAtom, workingThreadsAtom } from "./standing"
import {
  type GroupedThreads,
  renamingThreadAtom,
  type SidebarRow,
  threadsPanelOpenAtom,
} from "./threadsArea"
import { isLead } from "./Leads"
import { useParams } from "@tanstack/react-router"
import { type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { PlaceTag, Thread, ThreadGroup } from "@glass/contracts"

export type ThreadSection = PlaceTag | "working" | "settled"

const originalStarterFirst = (group: GroupedThreads): GroupedThreads => {
  const ids = new Set(group.members.map(({ id }) => id))
  const starters = new Set(group.members.map(({ startedBy }) => startedBy))

  const isOriginal = ({ id, startedBy }: Thread) =>
    starters.has(id) && (startedBy === null || !ids.has(startedBy))

  return {
    ...group,
    members: group.members.toSorted(
      (one, other) => Number(isOriginal(other)) - Number(isOriginal(one)),
    ),
  }
}

export const isThreadRow = (row: SidebarRow): row is Thread => !("members" in row)

const gatherGroups = (threads: ReadonlyArray<Thread>) => {
  const groups = new Map<string, ThreadGroup & { readonly members: Array<Thread> }>()

  for (const thread of threads) {
    if (thread.group === null) continue

    const group = groups.get(thread.group.id)

    if (group === undefined) groups.set(thread.group.id, { ...thread.group, members: [thread] })
    else group.members.push(thread)
  }

  return new Map([...groups].map(([id, group]) => [id, originalStarterFirst(group)]))
}

const settledRows = (
  settled: ReadonlyArray<Thread>,
  openGroups: ReadonlyMap<string, GroupedThreads>,
): ReadonlyArray<SidebarRow> => {
  const wholeGroups = gatherGroups(
    settled.filter(({ group }) => group !== null && !openGroups.has(group.id)),
  )

  return [
    ...new Set(
      settled.map((thread) => (thread.group && wholeGroups.get(thread.group.id)) ?? thread),
    ),
  ]
}

export const sidebarGroups = (
  shown: ReadonlyArray<Thread>,
  workingIds: ReadonlySet<string>,
  settledIds: ReadonlySet<string>,
) => {
  const allLeads = shown.filter(isLead)
  const leads = allLeads.filter(({ id }) => !settledIds.has(id))
  const leadsById = new Map(allLeads.map((lead) => [lead.id, lead]))
  const startedByLead = new Map(leads.map(({ id }) => [id, new Array<Thread>()]))
  const grouped: Array<Thread> = []
  const ordinary: Array<Thread> = []
  const working: Array<Thread> = []
  const settled: Array<Thread> = []

  for (const thread of shown) {
    if (isLead(thread)) continue

    const started = thread.startedBy === null ? undefined : startedByLead.get(thread.startedBy)

    if (settledIds.has(thread.id)) settled.push(thread)
    else if (started !== undefined) started.push(thread)
    else if (thread.group !== null) grouped.push(thread)
    else if (workingIds.has(thread.id)) working.push(thread)
    else ordinary.push(thread)
  }

  const groups = gatherGroups(grouped)

  return {
    leads,
    settledLeads: allLeads.filter(({ id }) => settledIds.has(id)),
    leadsById,
    startedByLead,
    groups: [...groups.values()],
    ordinary,
    working,
    settled: settledRows(settled, groups),
  }
}

export function useSidebarGroups(shown: ReadonlyArray<Thread>) {
  const workingIds = useAtomValue(workingThreadsAtom)
  const settledIds = useAtomValue(settledThreadsAtom)

  const renaming = useAtomValue(
    renamingThreadAtom,
    (threadId) => threadId !== null && shown.some(({ id }) => id === threadId),
  )

  const [unmoved, setUnmoved] = useState({ workingIds, settledIds })

  if (!renaming && (unmoved.workingIds !== workingIds || unmoved.settledIds !== settledIds))
    setUnmoved({ workingIds, settledIds })

  return useMemo(
    () => sidebarGroups(shown, unmoved.workingIds, unmoved.settledIds),
    [shown, unmoved],
  )
}

export function useRevealOpenThread(nav: RefObject<HTMLElement | null>) {
  const open = useParams({ strict: false }).threadId
  const panelOpen = useAtomValue(threadsPanelOpenAtom)
  const revealed = useRef<string | undefined>(undefined)

  useLayoutEffect(() => {
    if (!panelOpen || revealed.current === open) return

    revealed.current = open
    nav.current
      ?.querySelector('a[aria-current="page"], button[aria-current="true"]')
      ?.scrollIntoView({ block: "nearest" })
  }, [nav, panelOpen, open])
}

const gap = 2

const stride = { ordinary: 72 + gap, started: 48 + gap, lead: 52 + gap, group: 32 + gap }

const overscan = 4

export const leadKind = () => "lead" as const

export const startedKind = () => "started" as const

export const sidebarKind = (row: SidebarRow) => (isThreadRow(row) ? "ordinary" : "group")

const noMembers = (): ReadonlyArray<Thread> => []

export const groupMembers = (row: SidebarRow) => (isThreadRow(row) ? noMembers() : row.members)

export function useThreadWindow<T extends { readonly id: string }>(
  threads: ReadonlyArray<T>,
  kindOf: (row: T) => keyof typeof stride,
  expanded?: ReadonlyMap<string, ReadonlyArray<Thread>>,
  membersOf: (row: T) => ReadonlyArray<Thread> = noMembers,
) {
  const list = useRef<HTMLUListElement>(null)
  const open = useParams({ strict: false }).threadId
  const [focused, setFocused] = useState<string>()
  const [range, setRange] = useState({ start: 0, end: overscan * 2 })

  const positions = useMemo(() => {
    const offsets = [0]
    const indices = new Map<string, number>()
    let top = 0

    for (const [index, thread] of threads.entries()) {
      const { id } = thread
      indices.set(id, index)

      for (const child of expanded?.get(id) ?? membersOf(thread)) indices.set(child.id, index)
      top += stride[kindOf(thread)] + (expanded?.get(id)?.length ?? 0) * stride.started
      offsets.push(top)
    }

    return { offsets, indices }
  }, [threads, kindOf, expanded, membersOf])

  const renaming = useAtomValue(renamingThreadAtom)

  const current = open ? (positions.indices.get(open) ?? -1) : -1
  const focus = focused ? (positions.indices.get(focused) ?? -1) : -1

  useLayoutEffect(() => {
    const ul = list.current
    const nav = ul?.closest("nav")
    const viewport = nav?.parentElement

    if (!ul || !nav || !viewport || threads.length <= overscan * 2) return undefined

    const indexAt = (y: number) => positions.offsets.findLastIndex((offset) => offset <= y)

    const update = () => {
      const height = viewport.clientHeight

      if (!height || ul.hidden) return

      const scale = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1
      const top = (viewport.getBoundingClientRect().top - ul.getBoundingClientRect().top) / scale
      const bottom = top + height / scale
      const start = Math.max(0, indexAt(top) - overscan)
      const end = Math.min(threads.length, indexAt(bottom) + 1 + overscan)
      setRange((old) => (old.start === start && old.end === end ? old : { start, end }))
    }

    update()
    const observer = new ResizeObserver(update)
    observer.observe(nav)
    observer.observe(viewport)
    viewport.addEventListener("scroll", update)

    return () => {
      observer.disconnect()
      viewport.removeEventListener("scroll", update)
    }
  }, [positions, threads.length])

  const renamed = renaming === null ? -1 : (positions.indices.get(renaming) ?? -1)
  const indices = new Set([0, threads.length - 1, current, renamed])

  if (focus >= 0) {
    indices.add(focus - 1)
    indices.add(focus)
    indices.add(focus + 1)
  }

  const visibleRange = threads.length <= overscan * 2 ? { start: 0, end: threads.length } : range

  for (let i = visibleRange.start; i < Math.min(visibleRange.end, threads.length); i++)
    indices.add(i)

  const rows = [...indices]
    .filter((index) => index >= 0 && index < threads.length)
    .toSorted((a, b) => a - b)
    .flatMap((index, i, visible) => {
      const thread = threads[index]

      if (!thread) return []
      const previous = (visible[i - 1] ?? -1) + 1
      const skipped = (positions.offsets[index] ?? 0) - (positions.offsets[previous] ?? 0)

      return [{ thread, index, size: threads.length, skipped, setFocused }]
    })

  return { list, rows }
}

export type ThreadPosition = {
  index: number
  size: number
  skipped: number
  setFocused: (id: string | undefined) => void
}

export const rowAttributes = (
  { index, size, skipped, setFocused }: ThreadPosition,
  id: string,
) => ({
  "aria-posinset": index + 1,
  "aria-setsize": size,
  style: skipped ? { marginTop: `${skipped / 16}rem` } : undefined,
  onFocus: () => setFocused(id),
  onBlur: () => setFocused(undefined),
})
