import { Link } from "@tanstack/react-router"
import { useAtomValue } from "@effect/atom-react"
import {
  type Image,
  isFromAgent,
  parsePullRequestReference,
  presentedPlanOf,
  shownVisualizationOf,
  SUBAGENT_TOOL,
  type ToolCallPart,
  type TurnPart,
} from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, type Equivalence, Match, Predicate } from "effect"
import { Bot, Brain, Layers, LoaderCircle, Wrench } from "lucide-react"
import {
  type ComponentProps,
  createContext,
  memo,
  type ReactNode,
  use,
  useContext,
  useState,
} from "react"
import {
  type Components,
  defaultComponents,
  defaultRemarkPlugins,
  Streamdown,
  useIsCodeFenceIncomplete,
} from "streamdown"
import remarkBreaks from "remark-breaks"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { useHighlightedCode } from "@/hooks/use-highlighted-code"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { useWhenVisible } from "./useWhenVisible"
import { counted } from "./plural"
import { AttachedImages, sentFrom, UserMessage } from "./UserMessage"
import { firstParagraph } from "./firstParagraph"
import { PullRequestLink } from "./ThreadPullRequest"
import { isLoopback } from "./browserAddress"
import { BrowserLinks } from "./BrowserPane"
import { RequestCard } from "./RequestCard"
import { MermaidDiagram } from "./MermaidDiagram"
import { remarkGlassLinks, threadLinkedBy } from "./glassLinks"
import {
  FileImage,
  FileLink,
  FileLinks,
  isVideoFile,
  localFilePath,
  remarkLocalFiles,
  remarkShowFilePaths,
} from "./ThreadFiles"
import { InlineVideo } from "./ThreadVideo"
import { Visualization } from "./Visualization"
import { PlanLine } from "./PlanLine"
import { BackgroundReply } from "./BackgroundWorkEnded"
import { FailedCount } from "./FailedCount"
import { SubagentLine, subagentOf } from "./SubagentRow"
import {
  BackgroundToolCalls,
  callStatus,
  emptyBackgroundToolCallsAtom,
  hasDoneToolCall,
  ToolCallView,
  toolCallsOf,
  useToolCallInBackground,
  failedSubagents,
} from "./toolCalls"

const builtInView = (call: typeof ToolCallPart.Type) => {
  const planned = presentedPlanOf(call)

  if (planned !== null) return <PlanLine planned={planned} />

  const visualization = shownVisualizationOf(call)

  return visualization === null ? null : (
    <Visualization id={visualization.id} title={visualization.title} />
  )
}

const useToolCallView = () => {
  const screenView = useContext(ToolCallView)

  return (call: typeof ToolCallPart.Type) => builtInView(call) ?? screenView?.(call) ?? null
}

interface NestedPart {
  readonly part: TurnPart
  readonly index: number
  readonly nested: ReadonlyArray<NestedPart>
}

const NOTHING_NESTED: ReadonlyArray<NestedPart> = []

const sameNestedParts: Equivalence.Equivalence<ReadonlyArray<NestedPart>> = Arr.makeEquivalence(
  (a, b) => a.part === b.part && a.index === b.index && sameNestedParts(a.nested, b.nested),
)

const nestParts = (parts: ReadonlyArray<TurnPart>): ReadonlyArray<NestedPart> => {
  const calls = new Set(
    parts.flatMap((part) => (Predicate.isTagged(part, "ToolCall") ? [part.toolCallId] : [])),
  )

  const byParent = new Map<string | null, Array<number>>()

  parts.forEach((part, index) => {
    const parent =
      Predicate.isTagged(part, "ToolCall") &&
      part.parentToolCallId !== null &&
      calls.has(part.parentToolCallId)
        ? part.parentToolCallId
        : null

    const siblings = byParent.get(parent)

    if (siblings === undefined) byParent.set(parent, [index])
    else siblings.push(index)
  })

  const under = (parent: string | null): ReadonlyArray<NestedPart> =>
    (byParent.get(parent) ?? []).flatMap((index) => {
      const part = parts[index]

      if (part === undefined) return []

      const id = Predicate.isTagged(part, "ToolCall") ? part.toolCallId : null

      return [{ part, index, nested: id !== null && byParent.has(id) ? under(id) : NOTHING_NESTED }]
    })

  const items: Array<NestedPart> = []

  for (const item of under(null)) {
    const { part, index } = item

    if (!Predicate.isTagged(part, "BackgroundReply")) {
      items.push(item)
      continue
    }

    const before = items.filter((other) => other.index < index - part.partCount).length

    items.push({ ...item, nested: items.splice(before) })
  }

  return items
}

type GroupKind = "steps" | "subagents"

type PartRun =
  | { readonly kind: GroupKind; readonly items: Arr.NonEmptyReadonlyArray<NestedPart> }
  | { readonly kind: null; readonly item: NestedPart }

const groupParts = (
  parts: ReadonlyArray<NestedPart>,
  kindOf: (part: TurnPart) => GroupKind | null,
): ReadonlyArray<PartRun> =>
  parts.reduce<Array<PartRun>>((runs, item) => {
    const last = runs.at(-1)
    const kind = kindOf(item.part)

    if (kind === null) runs.push({ kind, item })
    else if (last !== undefined && last.kind === kind)
      runs[runs.length - 1] = { kind, items: [...last.items, item] }
    else runs.push({ kind, items: [item] })

    return runs
  }, [])

const toolStatus = {
  running: { label: "Running", line: "running", standing: "running" },
  done: { label: "Done", line: undefined, standing: "done" },
  failed: { label: "Failed", line: "error", standing: "failed" },
  stopped: { label: "Stopped", line: undefined, standing: "stopped" },
  background: { label: "Running in the background", line: undefined, standing: "running" },
} as const

const standingOf = (call: typeof ToolCallPart.Type, inBackground: ReadonlySet<string>) =>
  toolStatus[callStatus(call, inBackground)].standing

const countWhere = <A,>(items: ReadonlyArray<A>, matches: (item: A) => boolean) =>
  items.filter(matches).length

const stepsTitle = (parts: ReadonlyArray<TurnPart>, inBackground: ReadonlySet<string>) => {
  const calls = toolCallsOf(parts)

  return [
    counted(calls.length, "tool call"),
    counted(parts.length - calls.length, "thought"),
    counted(
      countWhere(calls, (call) => callStatus(call, inBackground) === "failed"),
      "failed",
      "failed",
    ),
    counted(
      countWhere(calls, (call) => callStatus(call, inBackground) === "background"),
      "in the background",
      "in the background",
    ),
  ]
    .filter(Predicate.isString)
    .join(", ")
}

const subagentsTitle = (parts: ReadonlyArray<TurnPart>, inBackground: ReadonlySet<string>) => {
  const calls = toolCallsOf(parts)

  return [
    counted(calls.length, "subagent"),
    ...(["running", "done", "stopped"] as const).map((standing) =>
      counted(
        countWhere(calls, (call) => standingOf(call, inBackground) === standing),
        standing,
        standing,
      ),
    ),
  ]
    .filter(Predicate.isString)
    .join(" · ")
}

const partGroups: Record<
  GroupKind,
  {
    readonly icon: ReactNode
    readonly title: (parts: ReadonlyArray<TurnPart>, inBackground: ReadonlySet<string>) => string
  }
> = {
  steps: { icon: <Layers />, title: stepsTitle },
  subagents: { icon: <Bot />, title: subagentsTitle },
}

const usePartKind = () => {
  const toolCallView = useToolCallView()

  return (part: TurnPart): GroupKind | null => {
    if (Predicate.isTagged(part, "Thinking")) return "steps"

    if (!Predicate.isTagged(part, "ToolCall") || toolCallView(part) !== null) return null

    return part.name === SUBAGENT_TOOL ? "subagents" : "steps"
  }
}

export const useIsShown = () => {
  const toolCallView = useToolCallView()

  return (part: TurnPart) =>
    Predicate.isTagged(part, "ToolCall") &&
    part.parentToolCallId === null &&
    toolCallView(part) !== null
}

export function TurnParts(props: {
  parts: ReadonlyArray<TurnPart>
  streaming?: boolean
  eagerMarkdown?: boolean
  working?: string | undefined
}) {
  const [streamingAtMount] = useState(props.streaming ?? false)
  const eagerMarkdown = props.eagerMarkdown === true || streamingAtMount

  return (
    <GroupedParts
      items={nestParts(props.parts)}
      streaming={streamingAtMount}
      eagerMarkdown={eagerMarkdown}
      working={props.working}
    />
  )
}

const Still = createContext(false)

const workingIcon = <LoaderCircle className="animate-spin" />

function WorkingLine(props: { title: string }) {
  return (
    <Trace>
      <TraceLine status="running">
        <TraceIcon>{workingIcon}</TraceIcon>
        <TraceTitle>{props.title}</TraceTitle>
      </TraceLine>
    </Trace>
  )
}

function GroupedParts(props: {
  items: ReadonlyArray<NestedPart>
  streaming: boolean
  eagerMarkdown: boolean
  working?: string | undefined
}) {
  const kindOf = usePartKind()
  const runs = groupParts(props.items, kindOf)
  const last = runs.at(-1)
  const workingGroup = props.working !== undefined && last?.kind !== null ? last : undefined

  const shown = runs.map((run) => {
    const [first, ...rest] = run.kind === null ? [run.item] : run.items

    if (run.kind === null || (rest.length === 0 && run !== workingGroup))
      return (
        <PartView
          key={first.index}
          streaming={props.streaming}
          eagerMarkdown={props.eagerMarkdown}
          part={first.part}
          nested={first.nested}
        />
      )

    return (
      <PartGroup
        key={first.index}
        kind={run.kind}
        items={run.items}
        eagerMarkdown={props.eagerMarkdown}
        working={run === workingGroup ? props.working : undefined}
      />
    )
  })

  return (
    <Still value={props.working === undefined}>
      {shown}
      {props.working !== undefined && workingGroup === undefined && (
        <WorkingLine title={props.working} />
      )}
    </Still>
  )
}

const PartGroup = memo(
  function PartGroup(props: {
    kind: GroupKind
    items: ReadonlyArray<NestedPart>
    eagerMarkdown: boolean
    working?: string | undefined
  }) {
    const { working } = props
    const group = partGroups[props.kind]
    const parts = props.items.map(({ part }) => part)
    const calls = use(BackgroundToolCalls)
    const source = hasDoneToolCall(parts) ? calls : emptyBackgroundToolCallsAtom
    const title = useAtomValue(source, (inBackground) => group.title(parts, inBackground))

    return (
      <Trace>
        <TraceCollapsible growing={working !== undefined}>
          <TraceCollapsibleTrigger>
            <TraceLine status={working === undefined ? undefined : "running"}>
              <TraceIcon>{working === undefined ? group.icon : workingIcon}</TraceIcon>
              <TraceTitle>
                {working === undefined ? title : `${working} · ${title}`}
                <FailedCount count={failedSubagents(parts)} />
              </TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="flex flex-col gap-2">
            {props.items.map(({ part, index, nested }) => (
              <PartView
                key={index}
                part={part}
                nested={nested}
                eagerMarkdown={props.eagerMarkdown}
              />
            ))}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    )
  },
  (before, after) =>
    before.kind === after.kind &&
    before.working === after.working &&
    before.eagerMarkdown === after.eagerMarkdown &&
    sameNestedParts(before.items, after.items),
)

function FencedCode(props: { code: string; language: string }) {
  const { setElement, visible } = useWhenVisible()
  const lines = useHighlightedCode(props.code, visible ? props.language : "")

  return (
    <CodeBlock className="rounded-xl border-0 bg-muted dark:bg-muted">
      <CodeBlockHeader>
        <CodeBlockTitle>{props.language}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={props.code} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent ref={setElement} lineNumbers>
        {lines.map((line, index) => (
          <CodeBlockLine key={index}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  )
}

function MermaidBlock(props: { code: string }) {
  const incomplete = useIsCodeFenceIncomplete()
  const [invalid, setInvalid] = useState(false)
  const onInvalid = () => setInvalid(true)

  return incomplete || invalid ? (
    <FencedCode code={props.code} language="mermaid" />
  ) : (
    <CodeBlock className="rounded-xl border-0 bg-muted dark:bg-muted">
      <CodeBlockHeader>
        <CodeBlockTitle>mermaid</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={props.code} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <div className="m-1.5 mt-3 rounded-lg bg-background p-3">
        <MermaidDiagram source={props.code} onInvalid={onInvalid} />
      </div>
    </CodeBlock>
  )
}

const streamdownLinkClass = "wrap-anywhere font-medium text-primary underline"

function MarkdownLink(props: ComponentProps<typeof defaultComponents.a>) {
  const { href } = props
  const localPath = localFilePath(href)
  const browserLinks = use(BrowserLinks)

  if (localPath !== null) return <FileLink text={localPath}>{props.children}</FileLink>

  if (href !== undefined && browserLinks !== null && isLoopback(href))
    return (
      <a
        className={cn(streamdownLinkClass, props.className)}
        data-streamdown="link"
        href={href}
        rel="noreferrer"
        target="_blank"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey) return

          event.preventDefault()
          browserLinks.open(href)
        }}
      >
        {props.children}
      </a>
    )

  const linkedThread = threadLinkedBy(href)

  if (linkedThread !== null)
    return (
      <Link
        to="/threads/$threadId"
        params={{ threadId: linkedThread }}
        className={cn(streamdownLinkClass, props.className)}
      >
        {props.children}
      </Link>
    )

  const pullRequest = href === undefined ? null : parsePullRequestReference(href)

  if (href === undefined || pullRequest === null) return <defaultComponents.a {...props} />

  return (
    <PullRequestLink
      className={cn(streamdownLinkClass, props.className)}
      data-streamdown="link"
      href={href}
      pullRequest={pullRequest}
    >
      {props.children}
    </PullRequestLink>
  )
}

function MarkdownImage(props: ComponentProps<typeof defaultComponents.img>) {
  const localPath = localFilePath(props.src)

  if (localPath === null) return <defaultComponents.img {...props} />

  return isVideoFile(localPath) ? (
    <InlineVideo path={localPath} alt={props.alt} />
  ) : (
    <FileImage path={localPath} alt={props.alt} />
  )
}

const markdownComponents: Components = {
  a: MarkdownLink,
  img: MarkdownImage,
  table: ({ node: _node, ...props }) => (
    <div className="thread-markdown-table">
      <table {...props} />
    </div>
  ),
  code: (props) => {
    const language = /language-(\S+)/.exec(props.className ?? "")?.[1] ?? ""

    if (!Predicate.isString(props.children)) return <defaultComponents.code {...props} />

    if (!("data-block" in props))
      return (
        <FileLink text={props.children}>
          <defaultComponents.code {...props} />
        </FileLink>
      )

    return language === "mermaid" ? (
      <MermaidBlock code={props.children} />
    ) : (
      <FencedCode code={props.children} language={language} />
    )
  },
}

const remarkPlugins = [...Object.values(defaultRemarkPlugins), remarkLocalFiles, remarkGlassLinks]

function remarkHtmlAsText(this: { data: () => object }) {
  const data: { micromarkExtensions?: ReadonlyArray<unknown> } = this.data()
  data.micromarkExtensions = [
    ...(data.micromarkExtensions ?? []),
    { disable: { null: ["htmlFlow", "htmlText"] } },
  ]
}

const leadTextPlugins = [remarkShowFilePaths, ...remarkPlugins, remarkHtmlAsText, remarkBreaks]

export function ThreadMarkdown(props: {
  text: string
  streaming?: boolean
  leadText?: boolean
  defer?: boolean
}) {
  const parseNow = props.defer !== true || props.streaming === true || props.leadText === true
  const { setElement, visible } = useWhenVisible()
  const [parsed, setParsed] = useState(parseNow || visible)
  const className = cn("thread-markdown text-sm", props.leadText && "lead-text")

  if ((parseNow || visible) && !parsed) setParsed(true)

  if (!parsed) {
    return (
      <div ref={setElement} className={cn(className, "whitespace-pre-wrap")}>
        {props.text}
      </div>
    )
  }

  return (
    <div ref={props.defer === true ? setElement : undefined}>
      <Streamdown
        mode={props.streaming ? "streaming" : "static"}
        className={className}
        components={markdownComponents}
        remarkPlugins={props.leadText ? leadTextPlugins : remarkPlugins}
      >
        {props.text}
      </Streamdown>
    </div>
  )
}

export const agentMessagePreview = (message: string, images: ReadonlyArray<Image>) =>
  firstParagraph(message, "first-block") || (images.length > 0 ? "Image" : "")

export function AgentMessageBody(props: { message: string; images: ReadonlyArray<Image> }) {
  return (
    <>
      <AttachedImages images={props.images} />
      {props.message !== "" && (
        <FileLinks value={null}>
          <ThreadMarkdown text={props.message} leadText />
        </FileLinks>
      )}
    </>
  )
}

export function MessageFromAgent(props: {
  label: string | undefined
  message: string
  images: ReadonlyArray<Image>
}) {
  const { label, message, images } = props
  const preview = agentMessagePreview(message, images)

  return (
    <TraceCollapsible className="text-sm">
      <TraceCollapsibleTrigger>
        <span className="max-w-64 shrink-0 truncate font-medium text-foreground">{label}</span>
        {preview !== "" && (
          <span className="truncate transition-[opacity,visibility] duration-150 ease-out group-aria-expanded/trace-collapsible-trigger:invisible group-aria-expanded/trace-collapsible-trigger:opacity-0">
            · {preview}
          </span>
        )}
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2.5 text-foreground">
        <AgentMessageBody message={message} images={images} />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function ToolCallPartView(props: {
  call: typeof ToolCallPart.Type
  nested: ReadonlyArray<NestedPart>
  eagerMarkdown?: boolean
}) {
  const { call } = props
  const toolCallView = useToolCallView()
  const inBackground = useToolCallInBackground(call)
  const still = use(Still)
  const shown = toolCallView(call)

  if (shown !== null) return shown

  const shownStatus = inBackground ? "background" : call.status
  const status = toolStatus[shownStatus]
  const line = still && status.line === "running" ? undefined : status.line

  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          {call.name === SUBAGENT_TOOL ? (
            <SubagentLine
              subagent={subagentOf(call)}
              standing={status.standing}
              spoken={`${status.label}: Subagent`}
            />
          ) : (
            <TraceLine status={line}>
              <TraceIcon>
                <Wrench />
              </TraceIcon>
              <TraceTitle className="flex items-center gap-1">
                <span className="sr-only">{status.label}: </span>
                <span className="shrink-0 font-medium text-foreground">{call.name}</span>{" "}
                <span className="truncate font-mono text-xs">{call.inputSummary}</span>
                {shownStatus === "background" && (
                  <span aria-hidden className="shrink-0 text-xs">
                    · in the background
                  </span>
                )}
              </TraceTitle>
            </TraceLine>
          )}
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          <CodeBlock size="sm">
            <CodeBlockContent wrap className="max-h-64">
              {call.input}
            </CodeBlockContent>
          </CodeBlock>
          {props.nested.length > 0 && (
            <div className="flex flex-col gap-1 border-l pl-3">
              {props.nested.map(({ part, index, nested }) => (
                <PartView
                  key={index}
                  part={part}
                  nested={nested}
                  eagerMarkdown={props.eagerMarkdown === true}
                />
              ))}
            </div>
          )}
          {call.output !== null && (
            <CodeBlock size="sm">
              <CodeBlockContent
                wrap
                className={cn("max-h-80", call.status === "failed" && "text-destructive")}
              >
                {call.output}
              </CodeBlockContent>
            </CodeBlock>
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

export const PartView = memo(
  function PartView(props: {
    streaming?: boolean
    eagerMarkdown?: boolean
    part: TurnPart
    nested: ReadonlyArray<NestedPart>
  }) {
    return Match.value(props.part).pipe(
      Match.tagsExhaustive({
        Text: ({ text }) => (
          <div data-agent-reply>
            <ThreadMarkdown
              text={text}
              streaming={props.streaming === true}
              defer={props.eagerMarkdown !== true}
            />
          </div>
        ),
        Steer: ({ message, images, context }) => {
          const SentMessage = isFromAgent(context) ? MessageFromAgent : UserMessage

          return (
            <SentMessage
              label={["Steered", sentFrom(context)].filter(Predicate.isString).join(" · ")}
              message={message}
              images={images}
            />
          )
        },
        Thinking: ({ text }) => (
          <Trace>
            <TraceCollapsible>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceIcon>
                    <Brain />
                  </TraceIcon>
                  <TraceTitle>Thinking</TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent className="whitespace-pre-wrap">
                {text}
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>
        ),
        ToolCall: (call) => (
          <ToolCallPartView
            call={call}
            nested={props.nested}
            eagerMarkdown={props.eagerMarkdown === true}
          />
        ),
        PermissionRequest: (request) => <RequestCard part={request} />,
        Question: (question) => <RequestCard part={question} />,
        BackgroundReply: ({ work, failure }) => (
          <BackgroundReply work={work} failure={failure}>
            <GroupedParts
              items={props.nested}
              streaming={false}
              eagerMarkdown={props.eagerMarkdown === true}
            />
          </BackgroundReply>
        ),
      }),
    )
  },
  (before, after) =>
    before.part === after.part &&
    before.streaming === after.streaming &&
    before.eagerMarkdown === after.eagerMarkdown &&
    sameNestedParts(before.nested, after.nested),
)
