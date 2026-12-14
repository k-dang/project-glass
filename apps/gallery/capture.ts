import { _electron, type ElectronApplication, type Locator, type Page } from "@playwright/test"
import { type ChildProcess, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { pinDesktop, pinServer, workspaceBuild } from "../../scripts/pinBuild.ts"
import { startDemoWorkspace } from "../server/test/demoWorkspace.ts"
import { dashboardPainted, demoSeeded } from "../server/test/demoHome.ts"
import { removeGlassHome } from "../server/test/glassHome.ts"
import { galleryPage } from "./page.ts"
import { scrubVaryingText, settledPage, storageSizes, varyingText } from "./inPage.ts"
import { interactions } from "./interactions.ts"
import type { GalleryData, Shot, Size, Video } from "./shot.ts"
import { area, replayedStates, replays, states } from "./states.ts"

const root = resolve(import.meta.dirname, "../..")

const desktopDir = join(root, "apps/desktop")

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { only: { type: "string" } },
})

const out = resolve(process.env.INIT_CWD ?? process.cwd(), positionals[0] ?? ".gallery")

const capturedOn = new Date().toDateString()

const only = values.only === undefined ? null : new RegExp(values.only, "i")

const chosen = (label: string) => only === null || only.test(label)

const viewport = { width: 1280, height: 800 }

const shots: Array<Shot> = []

const videos: Array<Video> = []

const failures: Array<string> = []

const firstLine = (text: string) => text.split("\n")[0]

const fileId = (index: number, label: string) =>
  `${String(index + 1).padStart(2, "0")}-${label.toLowerCase().replaceAll(/\W+/g, "-")}`

const fitTranscript = async (window: Page) => {
  const hidden = await window
    .getByRole("region", { name: "Transcript" })
    .evaluate((transcript) =>
      Math.max(
        0,
        ...[transcript, ...transcript.querySelectorAll("*")].map(
          (element) => element.scrollHeight - element.clientHeight,
        ),
      ),
    )

  await window.setViewportSize({ ...viewport, height: Math.min(viewport.height + hidden, 6000) })
}

const clipAround = async (focus: Locator, padding: number, { width, height }: Size) => {
  await focus.first().waitFor()

  const boxes = (await Promise.all((await focus.all()).map((part) => part.boundingBox()))).flatMap(
    (box) => (box === null ? [] : [box]),
  )

  const x = Math.max(0, Math.floor(Math.min(...boxes.map((box) => box.x)) - padding))
  const y = Math.max(0, Math.floor(Math.min(...boxes.map((box) => box.y)) - padding))
  const right = Math.max(...boxes.map((box) => box.x + box.width)) + padding
  const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + padding

  return {
    x,
    y,
    width: Math.min(width, Math.ceil(right)) - x,
    height: Math.min(height, Math.ceil(bottom)) - y,
  }
}

const writeThumbnail = async (app: ElectronApplication, from: string, to: string) => {
  const thumbnail = await app.evaluate(({ nativeImage }, path) => {
    const image = nativeImage.createFromPath(path)

    return (image.getSize().width > 320 ? image.resize({ width: 320, quality: "best" }) : image)
      .toPNG()
      .toString("base64")
  }, from)

  writeFileSync(to, Buffer.from(thumbnail, "base64"))
}

const writeCrop = async (
  app: ElectronApplication,
  from: string,
  to: string,
  clip: Awaited<ReturnType<typeof clipAround>>,
) => {
  const cropped = await app.evaluate(
    ({ nativeImage }, [path, rectangle]) =>
      nativeImage.createFromPath(path).crop(rectangle).toPNG().toString("base64"),
    [from, clip] as const,
  )

  writeFileSync(to, Buffer.from(cropped, "base64"))
}

const failed = async (window: Page, id: string, reason: string) => {
  failures.push(reason)
  console.error(`✗ ${reason}`)
  await window.screenshot({ path: join(out, "failures", `${id}.png`) }).catch(() => undefined)
}

const settle = async (window: Page) => {
  try {
    await demoSeeded(home)
    await window.evaluate(dashboardPainted("everyday"))
  } catch (error) {
    await window.screenshot({ path: join(out, "failures", "settle.png") })
    throw error
  }

  await area(window, "Threads")
  // WARNING: Times, ports, Storage sizes and replays' temp folders differ every run.
  await window.evaluate(scrubVaryingText, [varyingText.source, storageSizes.source] as const)
  await window.evaluate(settledPage)
}

const writeTree = async (window: Page, path: string) => {
  const tree = await window.locator("body").ariaSnapshot()
  const focus = window.locator("*:focus")

  const focused =
    (await focus.count()) === 0 ? "nothing" : (await focus.ariaSnapshot()).split("\n")[0]

  const steadyTree = `focused: ${focused}\n${tree}\n`.replaceAll(varyingText, (id) =>
    id.replaceAll(/[0-9A-Za-z]/g, "0"),
  )

  writeFileSync(path, steadyTree)
}

// WARNING: Shader surfaces animate on the GPU, so no two screenshots of them match.
const shadersHidden = '[data-slot="shader-surface"] { visibility: hidden }'

const capture = async (app: ElectronApplication, services: ChildProcess) => {
  const thumbnails: Array<Promise<void>> = []
  const window = await app.firstWindow()
  window.setDefaultTimeout(60_000)
  window.on("crash", () => console.error("✗ The window's renderer crashed"))
  await window.getByRole("main", { name: "Dashboard" }).waitFor()
  console.log("Waiting for the demo to settle...")
  services.send(await window.evaluate("window.glass.backendEndpoint()"))
  await settle(window)

  const all = [...states, ...replayedStates(await replays(window))].filter((state) =>
    chosen(`${state.area} / ${state.name}`),
  )

  for (const [index, state] of all.entries()) {
    const label = `${state.area} / ${state.name}`
    const id = fileId(index, `${state.area}-${state.name}`)

    try {
      if ((await state.reach(window)) === "nothing new") {
        console.log(`- ${label}: nothing new to show`)
        continue
      }

      await window
        .locator('[aria-busy="true"], [data-loading-status="loading"]')
        .filter({ visible: true })
        .first()
        .waitFor({ state: "detached" })

      if (state.wholeTranscript) {
        await window.evaluate(settledPage)
        await fitTranscript(window)
      }

      await window.emulateMedia({ colorScheme: "light" })
      await window.evaluate(settledPage)
      await writeTree(window, join(out, "shots", `${id}.aria.yml`))

      const size = window.viewportSize() ?? viewport

      const clip =
        state.focus === undefined
          ? null
          : await clipAround(state.focus(window), state.focusPadding ?? 16, size)

      for (const scheme of ["light", "dark"] as const) {
        if (scheme === "dark") {
          await window.emulateMedia({ colorScheme: scheme })
          await window.evaluate(settledPage)
        }

        const whole = join(out, "shots", `${id}-${scheme}`)

        await window.screenshot({
          path: `${whole}.png`,
          scale: "css",
          animations: "disabled",
          mask: [window.locator("time")],
          style: shadersHidden,
        })

        const framings = [whole]

        // WARNING: A second, clipped screenshot rasterizes edges a shade differently now and then, so the focus is cut from the whole one.
        if (clip !== null) {
          await writeCrop(app, `${whole}.png`, `${whole}-focus.png`, clip)
          framings.push(`${whole}-focus`)
        }

        for (const framing of framings)
          thumbnails.push(
            writeThumbnail(app, `${framing}.png`, `${framing}-thumb.png`).catch((error) => {
              failures.push(`${label} thumbnail: ${firstLine(String(error))}`)
            }),
          )
      }

      shots.push({
        id,
        area: state.area,
        name: state.name,
        ...size,
        focus: clip === null ? null : { width: clip.width, height: clip.height },
      })
      await state.after?.(window)
      console.log(`✓ ${label}`)
    } catch (error) {
      await failed(window, id, `${label}: ${firstLine(String(error))}`)
    } finally {
      if (state.wholeTranscript) await window.setViewportSize(viewport)
    }
  }

  await Promise.all(thumbnails)
  await record(window)
}

const record = async (window: Page) => {
  await window.emulateMedia({ colorScheme: "light" })
  await window.screencast.showActions({ position: "top" })

  for (const [index, interaction] of interactions.filter(({ name }) => chosen(name)).entries()) {
    const id = fileId(index, interaction.name)
    const video = join(out, "videos", `${id}.webm`)
    let recorded = false
    await window.screencast.start({ path: video, size: viewport })

    try {
      await interaction.run(window)
      recorded = true
      videos.push({ id, name: interaction.name })
      console.log(`✓ ${interaction.name}`)
    } catch (error) {
      await failed(window, id, `${interaction.name}: ${firstLine(String(error))}`)
    } finally {
      await window.screencast.stop()
    }

    if (!recorded) rmSync(video, { force: true })
  }
}

const home = mkdtempSync(join(tmpdir(), "glass-gallery-"))

let services: Awaited<ReturnType<typeof startDemoWorkspace>> | undefined

try {
  await pinServer(root, home, "gallery")
  await pinDesktop(root, home)
  const transcripts = join(home, "apps/server/test/transcripts")
  const { ELECTRON_RUN_AS_NODE: _node, VITE_DEV_SERVER_URL: _devServer, ...inherited } = process.env

  const env = {
    ...inherited,
    GLASS_HOME: home,
    GLASS_REPLAYED_TRANSCRIPTS: transcripts,
  }

  console.log("Replaying the recorded Claude Code, pi and Codex sessions...")

  // WARNING: The Inbox orders replayed Turns by when they replayed and Vitest orders files by past durations, so replay each adapter alone in a fixed order.
  for (const adapter of ["claudeAdapter", "piAdapter", "codexAdapter"]) {
    const replay = spawnSync(
      `pnpm --filter @glass/server exec vp test run ${adapter}.integration --sequence.shuffle=false`,
      { env, encoding: "utf8", shell: true },
    )

    if (replay.status !== 0) {
      console.error(replay.stdout, replay.stderr)
      throw new Error(`Replaying the ${adapter} sessions failed`)
    }
  }

  services = await startDemoWorkspace(home, "everyday", {
    transcripts,
    build: workspaceBuild(home),
  })

  mkdirSync(out, { recursive: true })

  for (const entry of ["shots", "videos", "failures", "index.html", "gallery.json"])
    rmSync(join(out, entry), { recursive: true, force: true })

  for (const folder of ["shots", "videos"]) mkdirSync(join(out, folder))

  const app = await _electron.launch({
    executablePath: createRequire(join(desktopDir, "package.json"))("electron"),
    args: [
      "-r",
      join(desktopDir, "e2e", "background.cjs"),
      join(home, "apps/desktop"),
      `--user-data-dir=${join(home, "user-data")}`,
    ],
    env: services.env,
  })

  try {
    await capture(app, services.child)
  } finally {
    await app.close()
  }
} finally {
  if (services) {
    services.child.kill()
    await services.closed
  }

  await removeGlassHome(home)
}

const gallery: GalleryData = {
  shots,
  videos,
  only: values.only ?? null,
  capturedAt: new Date().toLocaleString(),
  capturedOn,
}

writeFileSync(join(out, "gallery.json"), JSON.stringify(gallery))

writeFileSync(join(out, "index.html"), galleryPage(gallery))

console.log(
  `\n${shots.length} states and ${videos.length} interactions captured: ${join(out, "index.html")}`,
)

if (failures.length > 0) {
  console.error(`\nNot captured:\n${failures.map((failure) => `  ${failure}`).join("\n")}`)
  process.exitCode = 1
}
