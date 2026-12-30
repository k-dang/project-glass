import { Schema } from "effect"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { SourceMap } from "node:module"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import type { Cdp } from "../../verify-glass/scripts/cdp.ts"
import { CLICK_MARK, SHOWN_MARK } from "../../verify-glass/scripts/click.ts"
import { table } from "./table.ts"

const START_MARK = "glass-verify profile start"

const LONG_TASK_US = 50_000

const CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-devtools.timeline.frame",
  "blink.user_timing",
  "v8.execute",
  "disabled-by-default-v8.cpu_profiler",
]

const INVALIDATION_CATEGORIES = [
  "disabled-by-default-devtools.timeline.invalidationTracking",
  "disabled-by-default-devtools.timeline.stack",
]

const TraceId = Schema.Union([Schema.String, Schema.Number])

const TraceEvent = Schema.Struct({
  name: Schema.String,
  cat: Schema.String,
  ph: Schema.String,
  pid: Schema.Number,
  tid: Schema.Number,
  ts: Schema.Number,
  dur: Schema.optional(Schema.Number),
  id: Schema.optional(TraceId),
  id2: Schema.optional(Schema.Struct({ local: Schema.optional(TraceId) })),
  args: Schema.optional(Schema.Any),
})

type TraceEvent = typeof TraceEvent.Type

const DataCollected = Schema.Struct({ value: Schema.Array(TraceEvent) })

interface CallFrame {
  readonly functionName: string
  readonly url: string
  readonly lineNumber: number
  readonly columnNumber: number
}

interface ProfileNode {
  readonly id: number
  readonly callFrame: CallFrame
  readonly parent?: number
}

interface CpuProfile {
  readonly nodes: ReadonlyArray<ProfileNode>
  readonly samples: ReadonlyArray<number>
  readonly timestamps: ReadonlyArray<number>
}

const Empty = Schema.Struct({})

const record = async (page: Cdp, seconds: number, invalidations: boolean) => {
  const events: Array<TraceEvent> = []

  const stopData = page.on("Tracing.dataCollected", (params) => {
    events.push(...Schema.decodeUnknownSync(DataCollected)(params).value)
  })

  const complete = new Promise((resolve) => page.on("Tracing.tracingComplete", resolve))
  await page.send("Tracing.start", Empty, {
    transferMode: "ReportEvents",
    traceConfig: {
      includedCategories: invalidations ? [...CATEGORIES, ...INVALIDATION_CATEGORIES] : CATEGORIES,
    },
  })
  await page.evaluate(`performance.mark(${JSON.stringify(START_MARK)})`, Schema.Unknown)
  console.log(`profile: recording the renderer for ${seconds}s; drive the workload now`)
  await sleep(seconds * 1000)
  page.fire("Tracing.end")
  await complete
  stopData()

  return events
}

const rendererMainThread = (events: ReadonlyArray<TraceEvent>) => {
  const start = events.find((event) => event.name === START_MARK)

  if (start === undefined) throw new Error("the trace holds no start mark from the window")

  return { pid: start.pid, tid: start.tid, origin: start.ts }
}

const cpuProfileOf = (
  events: ReadonlyArray<TraceEvent>,
  thread: { pid: number; tid: number },
): CpuProfile | undefined => {
  const head = events.find(
    (event) => event.name === "Profile" && event.pid === thread.pid && event.tid === thread.tid,
  )

  if (head === undefined) return undefined
  const nodes: Array<ProfileNode> = []
  const samples: Array<number> = []
  const timestamps: Array<number> = []
  let at: number = head.args.data.startTime

  for (const event of events) {
    if (event.name !== "ProfileChunk" || event.pid !== head.pid || event.id !== head.id) continue
    const { cpuProfile, timeDeltas = [] } = event.args.data

    for (const node of cpuProfile.nodes ?? []) {
      const { functionName = "", url = "", lineNumber = -1, columnNumber = -1 } = node.callFrame
      nodes.push({ ...node, callFrame: { functionName, url, lineNumber, columnNumber } })
    }

    for (const [index, sample] of (cpuProfile.samples ?? []).entries()) {
      at += timeDeltas[index] ?? 0
      samples.push(sample)
      timestamps.push(at)
    }
  }

  return { nodes, samples, timestamps }
}

const toCpuProfileFile = (profile: CpuProfile) => {
  const children = new Map<number, Array<number>>()

  for (const node of profile.nodes) {
    if (node.parent === undefined) continue
    const siblings = children.get(node.parent) ?? []
    siblings.push(node.id)
    children.set(node.parent, siblings)
  }

  return {
    nodes: profile.nodes.map(({ id, callFrame }) => ({
      id,
      callFrame: { scriptId: "0", ...callFrame },
      children: children.get(id) ?? [],
    })),
    startTime: profile.timestamps[0] ?? 0,
    endTime: profile.timestamps.at(-1) ?? 0,
    samples: profile.samples,
    timeDeltas: profile.timestamps.map((at, index) => at - (profile.timestamps[index - 1] ?? at)),
  }
}

const sourceMapper = (rendererDir: string) => {
  const maps = new Map<string, SourceMap | undefined>()

  const mapFor = (url: string) => {
    if (!maps.has(url)) {
      const path = /^glass:\/\/app\/(.+\.js)$/.exec(url)?.[1]
      const file = path === undefined ? undefined : join(rendererDir, `${path}.map`)
      maps.set(
        url,
        file !== undefined && existsSync(file)
          ? new SourceMap(JSON.parse(readFileSync(file, "utf8")))
          : undefined,
      )
    }

    return maps.get(url)
  }

  return (frame: CallFrame) => {
    const name = frame.functionName || "(anonymous)"

    if (frame.url === "")
      return { name, location: "", owner: name.startsWith("(") ? name : "native" }
    const origin = mapFor(frame.url)?.findOrigin(frame.lineNumber + 1, frame.columnNumber + 1)

    if (origin === undefined || !("fileName" in origin)) {
      return { name, location: `${frame.url}:${frame.lineNumber + 1}`, owner: frame.url }
    }

    const source = origin.fileName.replaceAll("\\", "/")
    const inPackage = source.lastIndexOf("node_modules/")

    const short =
      inPackage >= 0
        ? source.slice(inPackage + "node_modules/".length)
        : source.slice(Math.max(0, source.indexOf("src/")))

    const owner = inPackage >= 0 ? (/^(@[^/]+\/[^/]+|[^/]+)/.exec(short)?.[1] ?? short) : "app"

    return { name: origin.name || name, location: `${short}:${origin.lineNumber}`, owner }
  }
}

type SourceMapper = ReturnType<typeof sourceMapper>

type Mapped = ReturnType<SourceMapper>

const nodeLabels = (profile: CpuProfile, map: SourceMapper) => {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]))
  const labels = new Map<number, Mapped>()

  const labelOf = (id: number): Mapped => {
    const known = labels.get(id)

    if (known !== undefined) return known
    const node = nodes.get(id)

    if (node === undefined) throw new Error(`the CPU profile has no node ${id}`)
    let mapped = map(node.callFrame)

    if (mapped.owner === "native" && node.parent !== undefined) {
      const caller = labelOf(node.parent)

      if (!caller.name.startsWith("("))
        mapped = { ...mapped, location: `← ${caller.name} ${caller.location}`.trimEnd() }
    }

    labels.set(id, mapped)

    return mapped
  }

  for (const node of profile.nodes) labelOf(node.id)

  return labels
}

const selfTimes = (
  profile: CpuProfile,
  byId: ReadonlyMap<number, Mapped>,
  from = -Infinity,
  to = Infinity,
) => {
  const totals = new Map<string, { mapped: Mapped; us: number }>()

  for (const [index, sample] of profile.samples.entries()) {
    const at = profile.timestamps[index]
    const next = profile.timestamps[index + 1]

    if (at === undefined || next === undefined || at < from || at >= to) continue
    const mapped = byId.get(sample)

    if (mapped === undefined || mapped.name === "(idle)") continue
    const key = `${mapped.name}@${mapped.location}`
    const entry = totals.get(key) ?? { mapped, us: 0 }
    entry.us += next - at
    totals.set(key, entry)
  }

  return [...totals.values()].toSorted((a, b) => b.us - a.us)
}

const ms = (us: number) => (us / 1000).toFixed(1)

const STYLE_EVENTS = new Set(["UpdateLayoutTree", "RecalculateStyles"])

interface Click {
  readonly label: string
  readonly atUs: number
  readonly nextFrameUs: number | undefined
  readonly shown: { readonly text: string; readonly frameUs: number | undefined } | undefined
}

const clicksOf = (
  events: ReadonlyArray<TraceEvent>,
  onMain: ReadonlyArray<TraceEvent>,
  pid: number,
) => {
  const marks = onMain.filter((event) => event.cat === "blink.user_timing")

  const commits = onMain
    .flatMap((event) => (event.name === "Commit" ? [event.ts + (event.dur ?? 0)] : []))
    .toSorted((a, b) => a - b)

  const begun = new Map<string | number, boolean>()
  const presented: Array<number> = []

  for (const event of events) {
    if (event.name !== "PipelineReporter" || event.pid !== pid) continue
    const key = event.id2?.local ?? event.id ?? ""

    if (event.ph === "b") {
      const state: string = event.args?.frame_reporter?.state ?? ""
      begun.set(key, state.startsWith("STATE_PRESENTED"))
    } else if (event.ph === "e" && begun.get(key)) {
      presented.push(event.ts)
    }
  }

  presented.sort((a, b) => a - b)

  const frameAfter = (at: number) => {
    const commit = commits.find((end) => end >= at)

    return commit === undefined ? undefined : presented.find((end) => end >= commit)
  }

  const clicks: Array<Click> = []

  for (const [index, mark] of marks.entries()) {
    if (!mark.name.startsWith(CLICK_MARK)) continue
    const following = marks.slice(index + 1)
    const nextClick = following.findIndex((other) => other.name.startsWith(CLICK_MARK))

    const shown = (nextClick < 0 ? following : following.slice(0, nextClick)).find((other) =>
      other.name.startsWith(SHOWN_MARK),
    )

    const nextFrame = frameAfter(mark.ts)
    const shownFrame = shown === undefined ? undefined : frameAfter(shown.ts)
    clicks.push({
      label: mark.name.slice(CLICK_MARK.length),
      atUs: mark.ts,
      nextFrameUs: nextFrame === undefined ? undefined : nextFrame - mark.ts,
      shown:
        shown === undefined
          ? undefined
          : {
              text: shown.name.slice(SHOWN_MARK.length),
              frameUs: shownFrame === undefined ? undefined : shownFrame - mark.ts,
            },
    })
  }

  return clicks
}

const RECALCS_SHOWN = 10

const CAUSES_SHOWN = 2

interface Invalidation {
  readonly reason: string
  readonly caller: string
  readonly nodes: number
  readonly wholePage: boolean
}

const invalidationsIn = (
  events: ReadonlyArray<TraceEvent>,
  map: SourceMapper,
): ReadonlyArray<Invalidation> => {
  const causes = new Map<string, Invalidation>()

  for (const event of events) {
    const { reason = "", subtree = false, nodeName = "", stackTrace } = event.args?.data ?? {}
    const frame = stackTrace?.[0]

    const { name, location } =
      frame === undefined
        ? { name: "no script", location: "" }
        : map({
            ...frame,
            lineNumber: frame.lineNumber - 1,
            columnNumber: frame.columnNumber - 1,
          })

    const caller = `${name} ${location}`.trimEnd()
    const key = `${reason}@${caller}`
    const known = causes.get(key)
    causes.set(key, {
      reason,
      caller,
      nodes: (known?.nodes ?? 0) + 1,
      wholePage: known?.wholePage === true || (subtree && /^HTML\b/.test(nodeName)),
    })
  }

  return [...causes.values()].toSorted(
    (a, b) => Number(b.wholePage) - Number(a.wholePage) || b.nodes - a.nodes,
  )
}

const styleRecalcs = (onMain: ReadonlyArray<TraceEvent>, origin: number) => {
  const recalcs: Array<{
    readonly ts: number
    readonly dur: number
    readonly elements: number
    readonly invalidations: ReadonlyArray<TraceEvent>
  }> = []

  let pending: Array<TraceEvent> = []
  let end = -Infinity

  for (const event of onMain.toSorted((a, b) => a.ts - b.ts)) {
    if (event.name === "StyleRecalcInvalidationTracking" && event.ts >= end) pending.push(event)

    if (!STYLE_EVENTS.has(event.name) || event.dur === undefined) continue

    if (event.ts >= origin)
      recalcs.push({
        ts: event.ts,
        dur: event.dur,
        elements: Number(event.args?.elementCount ?? 0),
        invalidations: pending,
      })

    pending = []
    end = event.ts + event.dur
  }

  return recalcs
}

export const profile = async ({
  page,
  seconds,
  invalidations,
  outBase,
  rendererDir,
}: {
  readonly page: Cdp
  readonly seconds: number
  readonly invalidations: boolean
  readonly outBase: string
  readonly rendererDir: string
}) => {
  const events = await record(page, seconds, invalidations)
  const traceFile = `${outBase}.trace.json`
  writeFileSync(traceFile, JSON.stringify({ traceEvents: events }))
  console.log(report(events, { seconds, outBase, rendererDir }))
}

export const report = (
  events: ReadonlyArray<TraceEvent>,
  {
    seconds,
    outBase,
    rendererDir,
  }: { readonly seconds: number; readonly outBase: string; readonly rendererDir: string },
) => {
  const traceFile = `${outBase}.trace.json`
  const thread = rendererMainThread(events)
  const since = (us: number) => `+${((us - thread.origin) / 1_000_000).toFixed(2)}s`
  const onMain = events.filter((event) => event.pid === thread.pid && event.tid === thread.tid)
  const cpu = cpuProfileOf(events, thread)
  const map = sourceMapper(rendererDir)
  const labels = cpu === undefined ? new Map<number, Mapped>() : nodeLabels(cpu, map)
  const lines = [`profile: ${seconds}s of the renderer → ${traceFile}`]

  const clicks = clicksOf(events, onMain, thread.pid)
  lines.push("", "Clicks (js-click to the frame presented)")

  if (clicks.length === 0) lines.push("  no js-click in the window")
  else
    lines.push(
      ...table(
        ["at", "next frame ms", "shown frame ms", "click"],
        clicks.map((click) => [
          since(click.atUs),
          click.nextFrameUs === undefined ? "-" : ms(click.nextFrameUs),
          click.shown === undefined
            ? "-"
            : click.shown.frameUs === undefined
              ? "no frame"
              : ms(click.shown.frameUs),
          click.shown === undefined ? click.label : `${click.label} until "${click.shown.text}"`,
        ]),
        { textLast: true },
      ),
    )

  const longTasks = onMain
    .flatMap(({ name, ts, dur }) =>
      name === "RunTask" && ts > thread.origin && dur !== undefined && dur > LONG_TASK_US
        ? [{ ts, dur }]
        : [],
    )
    .toSorted((a, b) => b.dur - a.dur)

  const timeIn = (task: { ts: number; dur: number }, names: (name: string) => boolean) =>
    onMain
      .filter(
        (event) =>
          names(event.name) &&
          event.ts >= task.ts &&
          event.ts + (event.dur ?? 0) <= task.ts + task.dur,
      )
      .reduce((sum, event) => sum + (event.dur ?? 0), 0)

  lines.push(
    "",
    `Long tasks (over ${LONG_TASK_US / 1000}ms): ${longTasks.length}, ${ms(
      longTasks.reduce((sum, task) => sum + task.dur, 0),
    )}ms in all`,
  )

  if (longTasks.length > 0)
    lines.push(
      ...table(
        ["at", "ms", "style ms", "layout ms", "hottest script function"],
        longTasks.slice(0, 15).map((task) => {
          const hottest =
            cpu === undefined
              ? undefined
              : selfTimes(cpu, labels, task.ts, task.ts + task.dur).find(
                  (entry) => !entry.mapped.name.startsWith("("),
                )

          return [
            since(task.ts),
            ms(task.dur),
            ms(timeIn(task, (name) => STYLE_EVENTS.has(name))),
            ms(timeIn(task, (name) => name === "Layout")),
            hottest === undefined
              ? "-"
              : `${hottest.mapped.name} ${hottest.mapped.location} (${ms(hottest.us)}ms)`,
          ]
        }),
        { textLast: true },
      ),
    )

  if (onMain.some((event) => event.name === "StyleRecalcInvalidationTracking")) {
    const recalcs = styleRecalcs(onMain, thread.origin)

    lines.push(
      "",
      `Style recalculations: ${recalcs.length}, ${ms(
        recalcs.reduce((sum, recalc) => sum + recalc.dur, 0),
      )}ms in all`,
      ...table(
        ["at", "ms", "elements", "caused by"],
        recalcs
          .toSorted((a, b) => b.dur - a.dur)
          .slice(0, RECALCS_SHOWN)
          .map((recalc) => [
            since(recalc.ts),
            ms(recalc.dur),
            String(recalc.elements),
            invalidationsIn(recalc.invalidations, map)
              .slice(0, CAUSES_SHOWN)
              .map(
                ({ reason, caller, nodes, wholePage }) =>
                  `${wholePage ? "WHOLE PAGE, " : ""}${reason} on ${nodes} nodes ← ${caller}`,
              )
              .join("; ") || "-",
          ]),
        { textLast: true },
      ),
    )
  }

  if (cpu === undefined) {
    lines.push("", "CPU: the trace holds no samples for the renderer's main thread")
  } else {
    const cpuFile = `${outBase}.cpuprofile`
    writeFileSync(cpuFile, JSON.stringify(toCpuProfileFile(cpu)))
    const functions = selfTimes(cpu, labels, thread.origin)
    const busy = functions.reduce((sum, entry) => sum + entry.us, 0)
    const share = (us: number) => `${((us / busy) * 100).toFixed(1)}%`
    const owners = new Map<string, number>()

    for (const entry of functions)
      owners.set(entry.mapped.owner, (owners.get(entry.mapped.owner) ?? 0) + entry.us)
    lines.push(
      "",
      `CPU: ${ms(busy)}ms busy on the main thread → ${cpuFile}`,
      ...table(
        ["self ms", "share", "function"],
        functions
          .slice(0, 20)
          .map((entry) => [
            ms(entry.us),
            share(entry.us),
            `${entry.mapped.name}  ${entry.mapped.location}`.trimEnd(),
          ]),
        { textLast: true },
      ),
      "",
      "Self time by owner",
      ...table(
        ["self ms", "share", "owner"],
        [...owners]
          .toSorted((a, b) => b[1] - a[1])
          .slice(0, 12)
          .map(([owner, us]) => [ms(us), share(us), owner]),
        { textLast: true },
      ),
    )
  }

  return lines.join("\n")
}
