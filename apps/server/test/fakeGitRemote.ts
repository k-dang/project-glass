import { Effect, Latch, type Layer, Predicate } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import { isolatedGitEnv } from "../src/gitEnv.ts"
import type { FakeCommit, PublishCommits } from "./fakePullRequest.ts"
import { fastImportData } from "./gitRepositories.ts"

const gitEnv = isolatedGitEnv()

const git = (directory: string, args: ReadonlyArray<string>, input?: Buffer) =>
  execFileSync("git", ["-C", directory, ...args], {
    env: gitEnv,
    input,
    encoding: "utf8",
    windowsHide: true,
  }).trim()

const IDENTITY = "Glass Fake <fake@glass.test> 0 +0000"

const MESSAGE = "Fake commit"

const objectId = (type: string, body: Buffer) =>
  createHash("sha1").update(`${type} ${body.byteLength}\0`).update(body).digest()

interface Tree extends Map<string, string | Tree> {}

const treeId = (tree: Tree): Buffer => {
  const entries = Array.from(tree, ([name, entry]) =>
    Predicate.isString(entry)
      ? {
          sortKey: Buffer.from(name),
          header: `100644 ${name}\0`,
          id: objectId("blob", Buffer.from(entry)),
        }
      : { sortKey: Buffer.from(`${name}/`), header: `40000 ${name}\0`, id: treeId(entry) },
  ).toSorted((a, b) => Buffer.compare(a.sortKey, b.sortKey))

  return objectId(
    "tree",
    Buffer.concat(entries.flatMap(({ header, id }) => [Buffer.from(header), id])),
  )
}

const rootTreeId = (files: FakeCommit["files"]) => {
  const root: Tree = new Map()

  for (const [path, contents] of Object.entries(files)) {
    const slash = path.lastIndexOf("/")
    const name = path.slice(slash + 1)
    let tree = root

    for (const part of slash < 0 ? [] : path.slice(0, slash).split("/")) {
      const child = tree.get(part)
      const next: Tree = child === undefined || Predicate.isString(child) ? new Map() : child
      tree.set(part, next)
      tree = next
    }

    tree.set(name, contents)
  }

  return treeId(root).toString("hex")
}

// WARNING: sha must hash what fast-import writes from stream: author defaults to committer, and parent is the ref's previous commit in the stream, since fast-import can't resolve an unwritten `from <sha>`.
const fakeCommit = (ref: string, files: FakeCommit["files"], parent?: string) => ({
  stream: [
    parent === undefined ? `reset ${ref}\n` : "",
    `commit ${ref}\n`,
    `committer ${IDENTITY}\n`,
    fastImportData(MESSAGE),
    "deleteall\n",
    ...Object.entries(files).map(
      ([path, contents]) => `M 100644 inline ${path}\n${fastImportData(contents)}`,
    ),
  ].join(""),
  sha: objectId(
    "commit",
    Buffer.from(
      [
        `tree ${rootTreeId(files)}\n`,
        parent === undefined ? "" : `parent ${parent}\n`,
        `author ${IDENTITY}\n`,
        `committer ${IDENTITY}\n`,
        `\n${MESSAGE}`,
      ].join(""),
    ),
  ).toString("hex"),
})

export interface TrafficMeter {
  readonly around: <A, E, R>(request: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly hold: () => void
  readonly release: () => void
  readonly gather: (count: number) => void
  readonly inFlight: number
  readonly mostAtOnce: number
}

export const trafficMeter = (): TrafficMeter => {
  let held = Latch.makeUnsafe(true)
  let gathering: { readonly count: number; readonly together: Latch.Latch } | null = null
  let inFlight = 0
  let mostAtOnce = 0

  return {
    around: (request) =>
      Effect.suspend(() => {
        mostAtOnce = Math.max(mostAtOnce, ++inFlight)

        if (gathering !== null && inFlight >= gathering.count) gathering.together.openUnsafe()
        const hold = gathering === null ? held.await : gathering.together.await

        return hold.pipe(
          Effect.andThen(request),
          Effect.ensuring(
            Effect.sync(() => {
              inFlight--
            }),
          ),
        )
      }),
    hold: () => {
      held = Latch.makeUnsafe()
      gathering = null
      mostAtOnce = 0
    },
    release: () => {
      held.openUnsafe()
    },
    gather: (count) => {
      gathering = { count, together: Latch.makeUnsafe() }
      mostAtOnce = 0
    },
    get inFlight() {
      return inFlight
    },
    get mostAtOnce() {
      return mostAtOnce
    },
  }
}

const packetLine = (line: string) =>
  `${(Buffer.byteLength(line) + 4).toString(16).padStart(4, "0")}${line}`

// WARNING: Runs upload-pack itself rather than through git http-backend, which spawns two more processes a request; each spawn adds about a quarter second to a checkout on Windows.
const uploadPack = (
  repository: string,
  request: HttpServerRequest.HttpServerRequest,
  advertising: boolean,
  body: Uint8Array,
) =>
  Effect.callback<HttpServerResponse.HttpServerResponse>((resume) => {
    const protocol = request.headers["git-protocol"] ?? ""

    const pack = spawn(
      "git",
      [
        "-c",
        "uploadpack.allowFilter=true",
        "upload-pack",
        "--stateless-rpc",
        ...(advertising ? ["--advertise-refs"] : []),
        repository,
      ],
      {
        env: { ...gitEnv, GIT_PROTOCOL: protocol },
        stdio: ["pipe", "pipe", "inherit"],
        windowsHide: true,
      },
    )

    const output: Array<Buffer> = []
    pack.stdout.on("data", (chunk: Buffer) => output.push(chunk))
    pack.on("error", (error) => resume(Effect.die(error)))
    pack.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") resume(Effect.die(error))
    })

    pack.on("close", () => {
      const service =
        advertising && !protocol.includes("version=2")
          ? `${packetLine("# service=git-upload-pack\n")}0000`
          : ""

      resume(
        Effect.succeed(
          HttpServerResponse.uint8Array(Buffer.concat([Buffer.from(service), ...output]), {
            headers: {
              "content-type": advertising
                ? "application/x-git-upload-pack-advertisement"
                : "application/x-git-upload-pack-result",
            },
          }),
        ),
      )
    })

    pack.stdin.end(request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body)

    return Effect.callback<void>((closed) => {
      pack.once("close", () => closed(Effect.void))
    })
  })

interface FakeGitRemote {
  readonly publish: PublishCommits
  readonly route: Layer.Layer<never, never, HttpRouter.HttpRouter>
}

export const startFakeGitRemote = Effect.fnUntraced(function* (options: {
  readonly traffic: TrafficMeter
  readonly unavailableRepositories: ReadonlySet<string>
  readonly timingOutRepositories: ReadonlySet<string>
}) {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "glass-git-remote-"))),
    (directory) => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  )

  const unimported = new Map<string, string>()

  const importPublished = (repository: string) => {
    const stream = unimported.get(repository)

    if (stream === undefined) return
    const directory = join(root, `${repository}.git`)

    if (!existsSync(directory)) git(root, ["init", "--bare", "--quiet", directory])

    git(directory, ["fast-import", "--quiet", "--force"], Buffer.from(stream))
    unimported.delete(repository)
  }

  const publish: PublishCommits = ({ owner, repo, number, base, head }) => {
    const repository = `${owner}/${repo}`.toLowerCase()
    const ref = `refs/pull/${number}/head`
    const baseCommit = fakeCommit(ref, base.files)
    const headCommit = fakeCommit(ref, head.files, baseCommit.sha)

    unimported.set(
      repository,
      (unimported.get(repository) ?? "") + baseCommit.stream + headCommit.stream,
    )

    return {
      base: { ...base, sha: baseCommit.sha },
      head: { ...head, sha: headCommit.sha },
    }
  }

  const serve = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const url = new URL(request.url, "http://fake")
    const [owner = "", repo = ""] = url.pathname.slice("/git/".length).split("/")
    const repository = `${owner}/${repo.replace(/\.git$/, "")}`

    if (options.unavailableRepositories.has(repository)) {
      return HttpServerResponse.text("Repository not found.", { status: 404 })
    }

    yield* Effect.sync(() => importPublished(repository.toLowerCase()))

    return yield* options.traffic.around(
      Effect.gen(function* () {
        if (options.timingOutRepositories.has(repository)) return yield* Effect.never

        const directory = join(root, `${repository.toLowerCase()}.git`)

        if (!existsSync(directory))
          return HttpServerResponse.text("Repository not found.", { status: 404 })

        const body = new Uint8Array(yield* Effect.orDie(request.arrayBuffer))

        return yield* uploadPack(directory, request, url.pathname.endsWith("/info/refs"), body)
      }),
    )
  })

  return { publish, route: HttpRouter.add("*", "/git/*", serve) } satisfies FakeGitRemote
})
