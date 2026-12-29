import { RegistryContext, useAtomMount, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { opensInDefaultApp } from "@glass/contracts/desktop"
import {
  emptyTranscript,
  type Thread,
  type ThreadFile,
  MAX_FOUND_FILES,
  type Turn,
  videoTypeOf,
} from "@glass/contracts"
import { Data, Effect, Exit, Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import type { Image, Link, Nodes, Root } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"
import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { DialogTrigger } from "@ui-sdk/react/dialog"
import { FileText, Film, FolderOpen, Globe, Image as ImageIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { AgentReviewMarkdown } from "./AgentReviewMarkdown"
import { Backend, backendRuntime, useBackendRuntime } from "./backend"
import type { TranscriptResult } from "./threadsArea"
import { fileName } from "./fileName"
import { ProblemAlert } from "./ProblemAlert"
import { problemOf } from "./problems"
import { createImageViewer, ImageViewer } from "./ImageViewer"
import { imageSrc } from "./pastedImages"
import { FileContentsView } from "./RepositoryBrowser"

const threadFileAtom = Atom.family((key: FileKey) =>
  backendRuntime.atom(Backend.use((backend) => backend.GetThreadFile(key))),
)

class FileKey extends Data.Class<{ readonly threadId: string; readonly path: string }> {}

const pathOf = (code: string) => code.trim().replace(/^\.\//, "")

const looksLikePath = (text: string) =>
  text.length <= 260 && /[./]/.test(text) && !/\s|:\/\/|\0/.test(text) && !text.startsWith("-")

export const childrenOf = (node: Nodes): ReadonlyArray<Nodes> =>
  "children" in node ? node.children : []

const inlineCodeIn = (node: Nodes): ReadonlyArray<string> =>
  node.type === "inlineCode" ? [node.value] : childrenOf(node).flatMap(inlineCodeIn)

const LOCAL_FILE = "/glass-file/"

const windowsPath = /^[a-z]:[\\/]/i

const destination = /\]\(\s*(?:<([^>]*)>|(\S+?))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)$/

const writtenUrl = (node: Link | Image, source: string) => {
  const start = node.position?.start.offset
  const end = node.position?.end.offset

  const written =
    start === undefined || end === undefined ? null : destination.exec(source.slice(start, end))

  const raw = written?.[1] ?? written?.[2]

  return raw !== undefined &&
    /^[a-z]:\\/i.test(raw) &&
    raw.replace(/\\([!-/:-@[-`{-~])/g, "$1") === node.url
    ? raw
    : node.url
}

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return null
  }
}

const localPathOf = (url: string) => {
  const written = url.replace(/#.*$/, "").replace(/:\d+(?::\d+)?$/, "")
  const path = decoded(written) ?? written
  const hasScheme = /^[a-z][\w+.-]*:/i.test(path) && !windowsPath.test(path)

  return path === "" || hasScheme || path.startsWith("//") || path.includes("\0")
    ? null
    : pathOf(path)
}

const forEachLocalFile = (
  node: Nodes,
  source: string,
  found: (node: Link | Image, path: string) => void,
) => {
  if (node.type === "link" || node.type === "image") {
    const path = localPathOf(writtenUrl(node, source))

    if (path !== null) found(node, path)
  }

  for (const child of childrenOf(node)) forEachLocalFile(child, source, found)
}

export const remarkLocalFiles = () => (tree: Root, file: { readonly value: unknown }) =>
  forEachLocalFile(tree, String(file.value), (node, path) => {
    node.url = LOCAL_FILE + encodeURIComponent(path)
  })

export const remarkShowFilePaths = () => (tree: Root, file: { readonly value: unknown }) =>
  forEachLocalFile(tree, String(file.value), (node, path) => {
    if (node.type === "image") return

    const namesPath = node.children.some(
      (child) => "value" in child && pathOf(child.value) === path,
    )

    if (!namesPath) node.children.push({ type: "text", value: ` (${path})` })
  })

export const localFilePath = (url: string | Blob | undefined) =>
  Predicate.isString(url) && url.startsWith(LOCAL_FILE)
    ? decoded(url.slice(LOCAL_FILE.length))
    : null

const readBeforeTurnEnds = (node: Link | Image) => node.type === "image"

const pathsIn = (text: string) => {
  const tree = fromMarkdown(text)
  const paths = inlineCodeIn(tree).map(pathOf).filter(looksLikePath)

  forEachLocalFile(tree, text, (node, path) => {
    if (!readBeforeTurnEnds(node)) paths.push(path)
  })

  return paths
}

const turnPaths = new WeakMap<Turn, ReadonlyArray<string>>()

const pathsOfTurn = (turn: Turn) => {
  const known = turnPaths.get(turn)

  if (known !== undefined) return known

  const paths = turn.parts.flatMap((part) =>
    Predicate.isTagged(part, "Text") ? pathsIn(part.text) : [],
  )

  turnPaths.set(turn, paths)

  return paths
}

const namedPaths = (turns: ReadonlyArray<Turn>) => {
  const named = new Set<string>()

  for (const turn of turns)
    if (turn.ended !== null)
      for (const path of pathsOfTurn(turn)) {
        named.delete(path)
        named.add(path)
      }

  return [...named].slice(-MAX_FOUND_FILES).toSorted()
}

const PATH_SEPARATOR = "\0"

export class NamedPathsKey extends Data.Class<{
  readonly threadId: string
  readonly pathsKey: string
}> {
  static fromPaths(threadId: string, paths: ReadonlyArray<string>) {
    return new NamedPathsKey({ threadId, pathsKey: paths.join(PATH_SEPARATOR) })
  }

  get paths(): ReadonlyArray<string> {
    return this.pathsKey === "" ? noFiles : this.pathsKey.split(PATH_SEPARATOR)
  }
}

export const foundFilesAtom = Atom.family((key: NamedPathsKey) =>
  backendRuntime.atom(
    key.pathsKey === ""
      ? Effect.succeed(noFiles)
      : Backend.use((backend) =>
          backend.FindThreadFiles({ threadId: key.threadId, paths: key.paths }),
        ),
  ),
)

const noFiles: ReadonlyArray<string> = []

export const lastEndedOf = (turns: ReadonlyArray<Turn>) =>
  turns.findLast((turn) => turn.ended !== null)?.id ?? null

const sameEndedTurns = (a: ReadonlyArray<Turn>, b: ReadonlyArray<Turn>) =>
  a.length === b.length && a.every((turn, index) => turn === b[index])

export interface EndedTurnsState {
  readonly initial: boolean
  readonly loaded: boolean
  readonly lastEnded: string | null
  readonly endedTurns: ReadonlyArray<Turn>
}

const sameEndedTurnsState = (a: EndedTurnsState, b: EndedTurnsState) =>
  a.initial === b.initial &&
  a.loaded === b.loaded &&
  a.lastEnded === b.lastEnded &&
  sameEndedTurns(a.endedTurns, b.endedTurns)

export const endedTurnsStateAtom = Atom.family(
  (transcript: Atom.Atom<TranscriptResult>): Atom.Atom<EndedTurnsState> =>
    Atom.map(transcript, (result): EndedTurnsState => {
      const value = AsyncResult.value(result)
      const turns = Option.getOrElse(value, () => emptyTranscript).turns
      const endedTurns = turns.filter((turn) => turn.ended !== null)

      return {
        initial: AsyncResult.isInitial(result),
        loaded: Option.isSome(value),
        lastEnded: endedTurns.at(-1)?.id ?? null,
        endedTurns,
      }
    }).pipe(Atom.withEquality(sameEndedTurnsState)),
)

const readAfterTurnAtom = Atom.family((_file: Atom.Atom<unknown>) =>
  Atom.make<string | null | undefined>(undefined),
)

function useRereadWhenTurnEnds(atom: Atom.Atom<unknown>, lastEnded: string | null | undefined) {
  const registry = useContext(RegistryContext)
  const refresh = useAtomRefresh(atom)
  const readAfterTurn = readAfterTurnAtom(atom)
  useAtomMount(readAfterTurn)

  useEffect(() => {
    if (lastEnded === undefined) return

    const before = registry.get(readAfterTurn)

    if (before === lastEnded || (lastEnded === null && before !== undefined)) return

    registry.set(readAfterTurn, lastEnded)

    if (before !== undefined) refresh()
  }, [registry, readAfterTurn, lastEnded, refresh])
}

function useRereadWhenMadeAgain(atom: Atom.Atom<unknown>, madeIn: string | undefined) {
  const refresh = useAtomRefresh(atom)
  const seen = useRef({ atom, madeIn })

  useEffect(() => {
    const before = seen.current
    seen.current = { atom, madeIn }

    if (before.atom === atom && before.madeIn !== undefined && before.madeIn !== madeIn) refresh()
  }, [atom, madeIn, refresh])
}

export function useFileLinks(
  threadId: string,
  endedTurns: ReadonlyArray<Turn>,
  loaded: boolean,
  open: (path: string) => void,
): FileLinksValue {
  const named = useMemo(() => namedPaths(endedTurns), [endedTurns])
  const atom = foundFilesAtom(NamedPathsKey.fromPaths(threadId, named))
  const result = AsyncResult.value(useAtomValue(atom))
  const [lastFoundFiles, setLastFoundFiles] = useState(noFiles)

  if (Option.isSome(result) && result.value !== lastFoundFiles) setLastFoundFiles(result.value)

  const lastEnded = loaded ? lastEndedOf(endedTurns) : undefined

  useRereadWhenTurnEnds(atom, lastEnded)

  const files = useMemo(() => new Set(lastFoundFiles), [lastFoundFiles])

  return { threadId, files, lastEnded, open }
}

interface FileLinksValue {
  readonly threadId: string
  readonly files: ReadonlySet<string>
  readonly lastEnded: string | null | undefined
  readonly open: (path: string) => void
}

export const FileLinks = createContext<FileLinksValue | null>(null)

export function FileImage(props: { path: string; alt: string | undefined }) {
  const links = useContext(FileLinks)
  const alt = props.alt || fileName(props.path)

  return links === null ? (
    <MediaAlt text={alt} />
  ) : (
    <LoadedImage links={links} path={props.path} alt={alt} />
  )
}

export function MediaAlt(props: { text: string }) {
  return <span className="text-muted-foreground">{props.text}</span>
}

export function useThreadImage(
  threadId: string,
  path: string,
  lastEnded: string | null | undefined,
  madeIn?: string,
) {
  const atom = threadFileAtom(new FileKey({ threadId, path }))
  const result = useAtomValue(atom)
  const file = AsyncResult.isFailure(result) ? null : Option.getOrNull(AsyncResult.value(result))

  useRereadWhenTurnEnds(atom, lastEnded)
  useRereadWhenMadeAgain(atom, lastEnded === null ? madeIn : undefined)

  return file?._tag === "ImageFile" ? imageSrc(file.mediaType, file.data) : null
}

function LoadedImage(props: { links: FileLinksValue; path: string; alt: string }) {
  const { links, path } = props
  const insideLink = useContext(InsideFileLink)
  const src = useThreadImage(links.threadId, path, links.lastEnded)

  if (src === null) return <MediaAlt text={props.alt} />

  const className = "max-h-96 max-w-full rounded-md border"

  return insideLink ? (
    <img src={src} alt={props.alt} className={className} />
  ) : (
    <ZoomableImage src={src} name={props.alt} title={path} className={className} />
  )
}

function ZoomableImage(props: { src: string; name: string; title: string; className: string }) {
  const [viewer] = useState(createImageViewer)

  return (
    <>
      <DialogTrigger
        controller={viewer}
        payload={{ images: [{ src: props.src, name: props.name }], index: 0 }}
        title={props.title}
        className="block cursor-zoom-in"
      >
        <img src={props.src} alt={props.name} className={props.className} />
      </DialogTrigger>
      <ImageViewer controller={viewer} />
    </>
  )
}

export const InsideFileLink = createContext(false)

export function FileLink(props: { text: string; children: ReactNode }) {
  const links = useContext(FileLinks)
  const insideLink = useContext(InsideFileLink)
  const path = pathOf(props.text)

  if (links === null || insideLink || !links.files.has(path)) return props.children

  return (
    <Button
      variant="bare"
      className="cursor-pointer underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground"
      onClick={() => links.open(path)}
    >
      <InsideFileLink value>{props.children}</InsideFileLink>
    </Button>
  )
}

export function useLocatedFile(threadId: string) {
  const runtime = useBackendRuntime()

  return async (path: string, use: (file: string) => Promise<void>) => {
    const located = await runtime.runPromiseExit(
      Backend.use((backend) => backend.LocateThreadFile({ threadId, path })),
    )

    if (Exit.isSuccess(located)) return use(located.value)

    toast({
      type: "error",
      title: `Couldn't find ${fileName(path)}`,
      description: problemOf(located.cause).detail,
    })
  }
}

export function ShowInFolder(props: { threadId: string; path: string }) {
  const withFile = useLocatedFile(props.threadId)

  return (
    <div className="flex shrink-0 justify-end border-b px-2 py-1">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => void withFile(props.path, window.glass.showInFolder)}
      >
        <FolderOpen aria-hidden />
        Show in folder
      </Button>
    </div>
  )
}

export const FilePane = memo(function FilePane(props: {
  threadId: string
  path: string
  local: boolean
  lastEnded: string | null
}) {
  return (
    <>
      {props.local && <ShowInFolder threadId={props.threadId} path={props.path} />}
      <FileOfThread {...props} />
    </>
  )
})

function FileOfThread(props: { threadId: string; path: string; lastEnded: string | null }) {
  const atom = threadFileAtom(new FileKey({ threadId: props.threadId, path: props.path }))

  const retry = useAtomRefresh(atom)

  useRereadWhenTurnEnds(atom, props.lastEnded)

  return AsyncResult.builder(useAtomValue(atom))
    .onInitial(() => (
      <p aria-busy className="p-5 text-sm text-muted-foreground">
        Loading…
      </p>
    ))
    .onFailure((cause) => (
      <div className="p-5">
        <ProblemAlert problem={problemOf(cause)} action={{ label: "Try again", run: retry }} />
      </div>
    ))
    .onSuccess((file) => <FileView path={props.path} file={file} />)
    .render()
}

const extension = (path: string) => /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? ""

export const opensInApp = (thread: Thread, path: string) =>
  Predicate.isTagged(thread.place, "local") && opensInDefaultApp(path)

export const isVideoFile = (path: string) => videoTypeOf(path) !== undefined

export const isHtmlFile = (path: string) => ["html", "htm"].includes(extension(path))

export const isImageFile = (path: string) => /\.(?:png|jpe?g|gif|webp|svg)$/i.test(path)

export const fileIcon = (path: string) =>
  Match.value(path).pipe(
    Match.when(isHtmlFile, () => Globe),
    Match.when(isImageFile, () => ImageIcon),
    Match.when(isVideoFile, () => Film),
    Match.orElse(() => FileText),
  )

function FileView(props: { path: string; file: ThreadFile }) {
  const { path, file } = props

  return Match.value(file).pipe(
    Match.tagsExhaustive({
      ImageFile: ({ mediaType, data }) => (
        <div className="min-h-0 flex-1 overflow-auto p-5">
          <ZoomableImage
            src={imageSrc(mediaType, data)}
            name={fileName(path)}
            title={path}
            className="max-w-full"
          />
        </div>
      ),
      TextFile: (text) =>
        Match.value(extension(path)).pipe(
          Match.when(Match.is("md", "markdown"), () => (
            <AgentReviewMarkdown
              markdown={text.text}
              className="min-h-0 flex-1 overflow-auto p-5"
            />
          )),
          Match.orElse(() => <FileContentsView path={path} contents={text} />),
        ),
      BinaryFile: (binary) => <FileContentsView path={path} contents={binary} />,
      FileTooLarge: (tooLarge) => <FileContentsView path={path} contents={tooLarge} />,
    }),
  )
}
