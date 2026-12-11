import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { structuredPatch } from "diff"
import pixelmatch from "pixelmatch"
import { PNG } from "pngjs"
import type { GalleryData, Shot } from "./shot.ts"

const [beforeArg, afterArg, outArg = ".gallery-diff"] = process.argv.slice(2)

if (beforeArg === undefined || afterArg === undefined) {
  console.error("Usage: pnpm gallery:diff <before> <after> [out]")
  process.exit(2)
}

const cwd = process.env.INIT_CWD ?? process.cwd()

const before = resolve(cwd, beforeArg)

const after = resolve(cwd, afterArg)

const out = resolve(cwd, outArg)

const inside = (dir: string, path: string) => {
  const route = relative(dir, path)

  return route !== ".." && !route.startsWith(`..${sep}`) && !isAbsolute(route)
}

if ([before, after].some((input) => inside(out, input) || inside(input, out))) {
  console.error(`Write the report outside both captures: ${out} overlaps one of them.`)
  process.exit(2)
}

const load = (dir: string): GalleryData =>
  JSON.parse(readFileSync(join(dir, "gallery.json"), "utf8"))

const label = (shot: Shot) => `${shot.area} / ${shot.name}`

const framings = (shot: Shot) =>
  (["light", "dark"] as const).flatMap((scheme) => [
    scheme,
    ...(shot.focus === null ? [] : [`${scheme}-focus`]),
  ])

interface Changed {
  readonly framing: string
  readonly change: string
  readonly before: string | null
  readonly after: string | null
  readonly diff: string | null
}

const copied = (from: string, name: string) => {
  copyFileSync(from, join(out, "images", name))

  return `images/${name}`
}

const compare = (a: Shot, b: Shot, index: number): ReadonlyArray<Changed> =>
  [...new Set([...framings(a), ...framings(b)])].flatMap((framing): ReadonlyArray<Changed> => {
    const name = `${String(index).padStart(3, "0")}-${framing}`
    const aPath = join(before, "shots", `${a.id}-${framing}.png`)
    const bPath = join(after, "shots", `${b.id}-${framing}.png`)

    if (!existsSync(bPath))
      return [
        {
          framing,
          change: "removed framing",
          before: copied(aPath, `${name}-before.png`),
          after: null,
          diff: null,
        },
      ]

    if (!existsSync(aPath))
      return [
        {
          framing,
          change: "new framing",
          before: null,
          after: copied(bPath, `${name}-after.png`),
          diff: null,
        },
      ]

    const aBytes = readFileSync(aPath)
    const bBytes = readFileSync(bPath)

    if (aBytes.equals(bBytes)) return []

    const aImage = PNG.sync.read(aBytes)
    const bImage = PNG.sync.read(bBytes)

    const pair = () => ({
      framing,
      before: copied(aPath, `${name}-before.png`),
      after: copied(bPath, `${name}-after.png`),
    })

    if (aImage.width !== bImage.width || aImage.height !== bImage.height)
      return [
        {
          ...pair(),
          change: `size ${aImage.width}×${aImage.height} → ${bImage.width}×${bImage.height}`,
          diff: null,
        },
      ]

    const diff = new PNG({ width: bImage.width, height: bImage.height })

    const pixels = pixelmatch(aImage.data, bImage.data, diff.data, bImage.width, bImage.height, {
      threshold: 0.02,
    })

    if (pixels === 0) return []

    writeFileSync(join(out, "images", `${name}-diff.png`), PNG.sync.write(diff))

    return [{ ...pair(), change: `${pixels} pixels differ`, diff: `images/${name}-diff.png` }]
  })

const treeOf = (dir: string, shot: Shot) => {
  const path = join(dir, "shots", `${shot.id}.aria.yml`)

  return existsSync(path) ? readFileSync(path, "utf8") : null
}

const treeChange = (a: Shot, b: Shot) => {
  const aTree = treeOf(before, a)
  const bTree = treeOf(after, b)

  if (aTree === null || bTree === null || aTree === bTree) return null

  return structuredPatch("before", "after", aTree, bTree, undefined, undefined, { context: 2 })
    .hunks.map(({ lines }) => lines.join("\n"))
    .join("\n…\n")
}

const beforeData = load(before)

const afterData = load(after)

if (beforeData.only !== afterData.only) {
  console.error(
    `Capture both with the same --only: before used ${beforeData.only ?? "none"}, after ${afterData.only ?? "none"}. Each state depends on the states captured before it.`,
  )
  process.exit(2)
}

if (beforeData.capturedOn !== afterData.capturedOn) {
  console.error(
    `Capture both on the same day: the app shows dates, so before (${beforeData.capturedOn}) and after (${afterData.capturedOn}) differ for that alone.`,
  )
  process.exit(2)
}

rmSync(out, { recursive: true, force: true })

for (const folder of ["images", "videos"]) mkdirSync(join(out, folder), { recursive: true })

const beforeShots = new Map(beforeData.shots.map((shot) => [label(shot), shot]))

const afterLabels = new Set(afterData.shots.map(label))

const removed = beforeData.shots.filter((shot) => !afterLabels.has(label(shot))).map(label)

const added = afterData.shots.filter((shot) => !beforeShots.has(label(shot))).map(label)

const changed = afterData.shots.flatMap((shot, index) => {
  const previous = beforeShots.get(label(shot))

  if (previous === undefined) return []

  const framingsChanged = compare(previous, shot, index)
  const tree = treeChange(previous, shot)

  return framingsChanged.length === 0 && tree === null
    ? []
    : [{ label: label(shot), framings: framingsChanged, tree }]
})

const beforeVideos = new Map(beforeData.videos.map((video) => [video.name, video]))

const copiedVideo = (from: string, name: string) => {
  copyFileSync(from, join(out, "videos", name))

  return `videos/${name}`
}

const afterVideos = new Map(afterData.videos.map((video) => [video.name, video]))

const videos = [...new Set([...beforeVideos.keys(), ...afterVideos.keys()])].map((name) => {
  const previous = beforeVideos.get(name)
  const next = afterVideos.get(name)

  return {
    name,
    before:
      previous === undefined
        ? null
        : copiedVideo(join(before, "videos", `${previous.id}.webm`), `${previous.id}-before.webm`),
    after:
      next === undefined
        ? null
        : copiedVideo(join(after, "videos", `${next.id}.webm`), `${next.id}-after.webm`),
  }
})

const videosAddedOrRemoved = videos.filter((video) => video.before === null || video.after === null)

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

const figure = (media: "img" | "video", src: string | null, caption: string) =>
  src === null
    ? `<figure><figcaption>${caption}: none</figcaption></figure>`
    : `<figure><figcaption>${caption}</figcaption>${media === "img" ? `<a href="${src}"><img src="${src}" loading="lazy"></a>` : `<video src="${src}" controls muted></video>`}</figure>`

const image = (src: string | null, caption: string) => figure("img", src, caption)

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Glass Gallery Diff</title>
<style>
:root { color-scheme: light dark; font: 14px system-ui, sans-serif; }
body { margin: 24px; }
h2 { margin-top: 40px; }
section { border-top: 1px solid #8884; padding: 16px 0; }
.row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.videos { grid-template-columns: repeat(2, 1fr); }
figure { margin: 0; min-width: 0; }
figcaption { font-size: 12px; opacity: .7; margin-bottom: 4px; }
img, video { width: 100%; border: 1px solid #8884; }
pre { font-size: 12px; overflow-x: auto; padding: 8px; border: 1px solid #8884; }
</style>
</head>
<body>
<h1>Glass Gallery Diff</h1>
<p>Before: ${escape(before)} (${escape(beforeData.capturedAt)})<br>After: ${escape(after)} (${escape(afterData.capturedAt)})</p>
<p>${changed.length} changed, ${added.length} added, ${removed.length} removed of ${afterData.shots.length} states; ${videos.length} interactions, ${videosAddedOrRemoved.length} added or removed.${afterData.only === null ? "" : ` Both captured with --only ${escape(afterData.only)}.`}</p>
${added.length + removed.length === 0 ? "" : `<h2>Added and removed states</h2><ul>${added.map((name) => `<li>Added: ${escape(name)}</li>`).join("")}${removed.map((name) => `<li>Removed: ${escape(name)}</li>`).join("")}</ul>`}
<h2>Changed states</h2>
${changed.length === 0 ? "<p>None.</p>" : ""}
${changed
  .map(
    (state) =>
      `<section><h3>${escape(state.label)}</h3>${state.tree === null ? "" : `<p>Accessibility tree and focus:</p><pre>${escape(state.tree)}</pre>`}${state.framings
        .map(
          (change) =>
            `<p>${escape(change.framing)}: ${change.change}</p><div class="row">${image(change.before, "Before")}${image(change.after, "After")}${change.diff === null ? "" : image(change.diff, "Difference")}</div>`,
        )
        .join("")}</section>`,
  )
  .join("\n")}
<h2>Interactions</h2>
<p>Videos aren't compared automatically; watch each pair.</p>
${videos
  .map(
    (video) =>
      `<section><h3>${escape(video.name)}</h3><div class="row videos">${figure("video", video.before, "Before")}${figure("video", video.after, "After")}</div></section>`,
  )
  .join("\n")}
</body>
</html>
`

writeFileSync(join(out, "index.html"), page)

console.log(
  `${changed.length} changed, ${added.length} added, ${removed.length} removed, ${videosAddedOrRemoved.length} interactions added or removed: ${join(out, "index.html")}`,
)

if (changed.length + added.length + removed.length + videosAddedOrRemoved.length > 0)
  process.exitCode = 1
