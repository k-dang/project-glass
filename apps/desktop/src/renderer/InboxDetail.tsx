import { DialogTrigger } from "@ui-sdk/react/dialog"
import { createImageViewer, ImageViewer, type PreviewImage } from "./ImageViewer"
import { imageSrc } from "./pastedImages"
import { AgentReviewMarkdown } from "./AgentReviewMarkdown"
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type CheckIn,
  type InboxIssue,
  type InboxRecruit,
  type InboxMergeAsk,
  type InboxThread,
  type InboxGlobalChat,
  type InboxItem,
  InputChoice,
  type OutsideAgentDecision,
  type OutsideAgentRequest,
  type AgentInput,
  type InputAttachment,
  type AgentInputAnswer,
  InputText,
  referenceText,
  shortSha,
} from "@glass/contracts"
import { Link, useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { Match } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { memo, type ReactNode, useId, useState } from "react"
import { GitPullRequest } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { useAnswerDraft, writtenAnswer } from "./answerDraft"
import { useMountWatch } from "./rendererEvents"
import { threadColumn } from "./threadColumn"
import { Backend, backendRuntime } from "./backend"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { ThreadChat, TranscriptProblem } from "./ThreadView"
import { globalChat, globalChatOpenAtom } from "./globalChat"
import { IssueReplies } from "./LeadDock"
import { IssueThreads, useOpenIssue } from "./Leads"
import { pickedAtom } from "./inboxArea"
import { InboxMerge } from "./InboxMerge"
import { MergeAskReport, ThreadReportCard } from "./Report"
import {
  contextOf,
  titleOf,
  type InboxAction,
  inboxItemKey,
  ItemIcon,
  Reasons,
  summaryParts,
  Waited,
} from "./inboxItem"
import { ProblemAlert } from "./ProblemAlert"
import { streamProblem, settledProblem } from "./problems"
import { PeerModel, RecruitActions } from "./SwarmRecruit"
import { RequestCard } from "./RequestCard"
import { checksLabels, StatusIcon } from "./status"

interface DetailProps<Item> {
  readonly item: Item
  readonly now: Date
}

interface WithActions {
  readonly actions: ReadonlyArray<InboxAction>
}

export function InboxDetail(props: DetailProps<InboxItem> & WithActions) {
  const { now, actions } = props

  return Match.valueTags(props.item, {
    Thread: (item) => <ThreadDetail item={item} now={now} actions={actions} />,
    Issue: (item) => <IssueDetail item={item} now={now} />,
    AgentInput: (item) => <AgentInputDetail item={item} now={now} />,
    CheckIn: (item) => <CheckInDetail item={item} now={now} />,
    OutsideAgentRequest: (item) => <OutsideAgentRequestDetail item={item} now={now} />,
    SwarmRecruit: (item) => <RecruitDetail item={item} now={now} />,
    GlobalChat: (item) => <GlobalChatDetail item={item} now={now} />,
  })
}

const detailWidth = cn(threadColumn, "w-full px-6")

function DetailShell(props: { children: ReactNode; buttons: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <div className={cn(detailWidth, "flex flex-col gap-5 py-6")}>{props.children}</div>
      </div>
      <DetailFooter buttons={props.buttons} />
    </div>
  )
}

function DetailFooter(props: { buttons: ReactNode; actions?: ReadonlyArray<InboxAction> }) {
  return (
    <footer className="border-t">
      <div className={cn(detailWidth, "flex min-h-14 flex-wrap items-center gap-2 py-3")}>
        {props.buttons}
        <p className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {props.actions?.map(({ key, label }) => (
            <span key={key} className="inline-flex items-center gap-1">
              <Kbd>{key}</Kbd>
              {label}
            </span>
          ))}
        </p>
      </div>
    </footer>
  )
}

function DetailHeader(props: { item: InboxItem; now: Date }) {
  return (
    <header className="flex flex-wrap items-center gap-2 text-sm">
      <ItemIcon item={props.item} className="size-4" />
      <span className="break-words font-medium">{contextOf(props.item)}</span>
      <Waited since={props.item.since} now={props.now} />
      <Reasons item={props.item} />
    </header>
  )
}

const answerAgentInputAtom = Atom.family((id: string) =>
  backendRuntime.fn((answer: AgentInputAnswer) =>
    Backend.use((backend) => backend.AnswerAgentInput({ id, answer })),
  ),
)

const attachmentsAtom = Atom.family((id: string) =>
  backendRuntime.atom(Backend.use((backend) => backend.GetInputAttachments({ id }))),
)

function RequestFiles({ id }: { id: string }) {
  const atom = attachmentsAtom(id)
  const files = useAtomValue(atom)
  const retry = useAtomRefresh(atom)

  return AsyncResult.match(files, {
    onInitial: () => (
      <output aria-busy className="text-sm text-muted-foreground">
        Loading attachments…
      </output>
    ),
    onFailure: ({ cause }) => (
      <ProblemAlert problem={streamProblem(cause)} action={{ label: "Retry", run: retry }} />
    ),
    onSuccess: ({ value }) => <InputAttachments attachments={value} />,
  })
}

const InputAttachments = memo(function InputAttachments({
  attachments,
}: {
  attachments: ReadonlyArray<InputAttachment>
}) {
  const [viewer] = useState(createImageViewer)

  const images: PreviewImage[] = []

  const files = attachments.map((file) => {
    if ("markdown" in file) return file
    const image = { name: file.name, src: imageSrc(file.mediaType, file.data) }
    const index = images.length
    images.push(image)

    return { ...image, index }
  })

  return (
    <>
      {files.map((file, index) => (
        <section key={index} className="min-w-0 overflow-hidden rounded-lg border">
          <h3 className="border-b bg-muted/40 px-4 py-2 text-xs font-medium break-words">
            {file.name}
          </h3>
          {"markdown" in file ? (
            <AgentReviewMarkdown markdown={file.markdown} className="p-4" />
          ) : (
            <DialogTrigger
              controller={viewer}
              payload={{
                images,
                index: file.index,
              }}
              aria-label={"Open " + file.name}
              className="flex w-full cursor-zoom-in justify-center focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <img src={file.src} alt={file.name} className="max-h-96 max-w-full object-contain" />
            </DialogTrigger>
          )}
        </section>
      ))}
      {images.length > 0 && <ImageViewer controller={viewer} />}
    </>
  )
})

function AgentInputDetail(props: DetailProps<AgentInput>) {
  const { item } = props
  const answering = answerAgentInputAtom(item.id)
  const sent = useAtomValue(answering)
  const answer = useAtomSet(answering)
  const [draft, update] = useAnswerDraft(item.id)
  const chosen = draft.chosen[0] ?? []
  const choice = chosen[0] ?? null
  const text = draft.text[0] ?? ""
  const textId = useId()
  const choicesId = useId()
  const typed = text.trim()
  const problem = settledProblem(sent)
  const isQuestion = item.type === "question"

  const textLabel = !isQuestion
    ? "Add a comment (optional)"
    : item.choices.length > 0
      ? "Or type an answer"
      : "Your answer"

  const submit = () => {
    if (!isQuestion) {
      if (choice !== null) answer(InputChoice.make(typed ? { choice, context: typed } : { choice }))

      return
    }

    if (typed !== "") answer(InputText.make({ text: writtenAnswer(chosen, typed) }))
    else if (choice !== null) answer(InputChoice.make({ choice }))
  }

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className={cn(detailWidth, "flex flex-col gap-4 py-6")}>
          <DetailHeader item={item} now={props.now} />
          <p className="font-semibold whitespace-pre-wrap break-words">{item.title}</p>
          {item.message && <p className="whitespace-pre-wrap break-words">{item.message}</p>}
          {item.attachments.length > 0 && <RequestFiles id={item.id} />}
          {item.choices.length > 0 && (
            <RadioGroup
              aria-labelledby={choicesId}
              value={choice}
              onValueChange={(value) => update({ ...draft, chosen: [value ? [value] : []] })}
            >
              <span id={choicesId} className="sr-only">
                Choices
              </span>
              {item.choices.map((label) => (
                <Label
                  key={label}
                  className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 font-normal transition-colors duration-150 ease-out hover:bg-muted/50 has-data-checked:border-info has-data-checked:bg-info/10"
                >
                  <RadioGroupItem value={label} className="mt-px" />
                  <span className="min-w-0 text-pretty break-words">{label}</span>
                </Label>
              ))}
            </RadioGroup>
          )}
        </div>
      </div>
      <div className="shrink-0 overflow-hidden pt-3 pb-4 [scrollbar-gutter:stable]">
        <div className={detailWidth}>
          <div className="flex flex-col gap-2 rounded-xl border p-3">
            <Label htmlFor={textId} className="sr-only">
              {textLabel}
            </Label>
            <Input
              className="border-0 shadow-none dark:bg-transparent"
              id={textId}
              placeholder={choice && isQuestion ? "Add context…" : textLabel}
              value={text}
              onChange={(event) => update({ ...draft, text: [event.target.value] })}
            />
            <div className="flex items-center justify-end gap-3">
              {choice && (
                <span className="mr-auto truncate text-xs text-muted-foreground">{choice}</span>
              )}
              <p className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Kbd>Enter</Kbd>
                sends
              </p>
              <Button
                type="submit"
                disabled={sent.waiting || (choice === null && (!isQuestion || typed === ""))}
              >
                Send
              </Button>
            </div>
            {problem !== null && (
              <p role="alert" className="text-xs text-destructive">
                {problem.detail}
              </p>
            )}
          </div>
        </div>
      </div>
    </form>
  )
}

const answerOutsideAgentRequestAtom = Atom.family((id: string) =>
  backendRuntime.fn((decision: OutsideAgentDecision) =>
    Backend.use((backend) => backend.AnswerOutsideAgentRequest({ id, decision })),
  ),
)

function OpenSwarm({ swarmId }: { swarmId: string }) {
  return (
    <Link
      to="/threads/swarm/$swarmId"
      params={{ swarmId }}
      className={buttonVariants({ variant: "outline" })}
    >
      Open swarm
    </Link>
  )
}

function RecruitDetail({ item, now }: DetailProps<InboxRecruit>) {
  const { swarmId, member } = item

  return (
    <DetailShell buttons={<RecruitActions swarmId={swarmId} member={member} enabled />}>
      <DetailHeader item={item} now={now} />
      <div className="space-y-2 text-sm">
        <p className="font-medium">{titleOf(item)}</p>
        <PeerModel member={member} />
        <p className="whitespace-pre-wrap wrap-anywhere">{member.purpose}</p>
        <p className="text-muted-foreground">
          This starts a fresh agent on the shared worktree and can incur charges.
        </p>
      </div>
      <OpenSwarm swarmId={swarmId} />
    </DetailShell>
  )
}

function OutsideAgentRequestDetail(props: DetailProps<OutsideAgentRequest>) {
  const { item } = props
  const answering = answerOutsideAgentRequestAtom(item.id)
  const sent = useAtomValue(answering)
  const answer = useAtomSet(answering)
  const problem = settledProblem(sent)

  return (
    <DetailShell
      buttons={
        <>
          <Button disabled={sent.waiting} onClick={() => answer("approve")}>
            Approve
          </Button>
          <Button variant="outline" disabled={sent.waiting} onClick={() => answer("deny")}>
            Deny
          </Button>
        </>
      }
    >
      <DetailHeader item={item} now={props.now} />
      <p className="text-sm text-pretty break-words">
        {item.name} will be able to read your pull requests, to-dos, and agents, start and message
        agents, start a review, and request input in the Inbox. It can send documents and ask you to
        review changes in a folder on this computer. The connection lasts 30 days. You can
        disconnect it in Settings.
      </p>
      <p className="text-sm text-pretty break-words text-muted-foreground">
        Approve only a sign-in you just started.
      </p>
      {problem !== null && (
        <p role="alert" className="text-xs text-destructive">
          {problem.detail}
        </p>
      )}
    </DetailShell>
  )
}

function CheckInDetail(props: DetailProps<CheckIn>) {
  const { item } = props
  const details = summaryParts(item.summary)?.details ?? ""

  return (
    <DetailShell
      buttons={
        <Link
          to="/inbox/check-ins/$checkInId"
          params={{ checkInId: item.id }}
          className={buttonVariants()}
        >
          Read the changes
        </Link>
      }
    >
      <DetailHeader item={item} now={props.now} />
      {details !== "" && (
        <p className="text-sm whitespace-pre-wrap text-pretty break-words">{details}</p>
      )}
    </DetailShell>
  )
}

function ThreadDetail(props: DetailProps<InboxThread> & WithActions) {
  const { thread } = props.item
  const atoms = threadAtoms(thread.id)
  const done = props.actions.find(({ key }) => key === "E")

  useMountWatch("InboxThreadDetail", thread.id)

  return (
    <ThreadAtomsContext value={atoms}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className={cn(detailWidth, "flex flex-col gap-4 pt-6 pb-2")}>
          <DetailHeader item={props.item} now={props.now} />
          <div className="max-h-[40vh] overflow-y-auto empty:hidden">
            <ThreadReportCard threadId={thread.id} />
          </div>
        </div>
        <TranscriptProblem />
        <ThreadChat thread={thread} place="inbox" />
        <DetailFooter
          actions={props.actions}
          buttons={
            <>
              <Link
                to="/threads/$threadId"
                params={{ threadId: thread.id }}
                className={buttonVariants({ variant: "outline" })}
              >
                Open the Thread
              </Link>
              {thread.swarmId !== null && <OpenSwarm swarmId={thread.swarmId} />}
              {done === undefined ? null : (
                <Button variant="outline" onClick={done.run}>
                  Done
                </Button>
              )}
            </>
          }
        />
      </div>
    </ThreadAtomsContext>
  )
}

function IssueDetail(props: DetailProps<InboxIssue>) {
  const { lead, number, description, merge, reason } = props.item

  const choices = Match.valueTags(reason, {
    NeedsYou: (ask) => (ask.merge ? undefined : ask.choices),
    Stalled: () => ["Ask again"],
  })

  const navigate = useNavigate()
  const pick = useAtomSet(pickedAtom)

  const openIssue = useOpenIssue(
    lead.id,
    () => void navigate({ to: "/threads/$threadId", params: { threadId: lead.id } }),
  )

  return (
    <DetailShell
      buttons={
        <>
          {merge !== null && (
            <InboxMerge merge={merge} onFailed={() => pick(inboxItemKey(props.item))} />
          )}
          <Button
            variant={merge === null && !choices ? "default" : "outline"}
            onClick={() => openIssue(number)}
          >
            Open {lead.name} at this Issue
          </Button>
        </>
      }
    >
      <DetailHeader item={props.item} now={props.now} />
      <p className="text-sm whitespace-pre-wrap text-pretty break-words">{description}</p>
      {choices && <IssueReplies inInbox issue={props.item} choices={choices} />}
      {merge !== null && <MergeAsk merge={merge} />}
      <IssueThreads leadId={lead.id} number={number} />
    </DetailShell>
  )
}

function MergeAsk(props: { merge: InboxMergeAsk }) {
  const { pullRequest, revision, threadId } = props.merge
  const checks = checksLabels[pullRequest.checks]

  return (
    <section
      aria-label="Pull request to merge"
      className="flex flex-col gap-3 rounded-lg border bg-card px-4 py-3 text-sm"
    >
      <div className="flex flex-col gap-1">
        <div className="flex items-start gap-2">
          <GitPullRequest aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <Link
            to="/reviews/$owner/$repo/$number"
            params={pullRequest.ref}
            className="font-medium text-pretty break-words underline-offset-4 hover:underline"
          >
            {pullRequest.title}
          </Link>
        </div>
        <p className="flex flex-wrap items-center gap-x-1.5 pl-6 text-xs text-muted-foreground">
          <span>
            {referenceText(pullRequest.ref)} at {shortSha(revision.head)}
          </span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1">
            <StatusIcon status={checks} className="size-3.5" />
            Checks {checks.label.toLowerCase()}
          </span>
        </p>
      </div>
      {threadId !== null && <MergeAskReport threadId={threadId} />}
    </section>
  )
}

function GlobalChatDetail(props: DetailProps<InboxGlobalChat>) {
  const open = useAtomSet(globalChatOpenAtom)

  return (
    <DetailShell buttons={<Button onClick={() => open(true)}>Open the Global chat</Button>}>
      <DetailHeader item={props.item} now={props.now} />
      <ThreadAtomsContext value={globalChat}>
        {props.item.requests.map((part) => (
          <RequestCard key={part.requestId} part={part} />
        ))}
      </ThreadAtomsContext>
    </DetailShell>
  )
}
