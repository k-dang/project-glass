import { DialogTrigger } from "@ui-sdk/react/dialog"
import { createImageViewer, ImageViewer, type PreviewImage } from "./ImageViewer"
import { imageSrc } from "./pastedImages"
import { AgentReviewMarkdown } from "./AgentReviewMarkdown"
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type CheckIn,
  type InboxItem,
  InputChoice,
  type OutsideAgentDecision,
  type OutsideAgentRequest,
  type AgentInput,
  type InputAttachment,
  type AgentInputAnswer,
  InputText,
} from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { Match, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { memo, type ReactNode, useId, useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { AnswerField, submitWithEnter } from "./AnswerField"
import { useAnswerDraft, writtenAnswer } from "./answerDraft"
import { threadColumn } from "./threadColumn"
import { Backend, backendRuntime } from "./backend"
import { contextOf, ItemIcon, kindOf, summaryParts, titleOf, Waited } from "./inboxItem"
import { ProblemAlert } from "./ProblemAlert"
import { streamProblem, settledProblem } from "./problems"

interface DetailProps<Item> {
  readonly item: Item
  readonly now: Date
}

export function InboxDetail({ item: shown, now }: DetailProps<InboxItem>) {
  return Match.valueTags(shown, {
    AgentInput: (item) => <AgentInputDetail item={item} />,
    CheckIn: (item) => <CheckInDetail item={item} now={now} />,
    OutsideAgentRequest: (item) => <OutsideAgentRequestDetail item={item} now={now} />,
  })
}

const detailWidth = cn(threadColumn, "w-full px-4 md:px-6")

export function InboxHeader({
  item,
  now,
  children,
}: DetailProps<InboxItem> & { children: ReactNode }) {
  return (
    <header className="h-12 shrink-0 overflow-hidden border-b [scrollbar-gutter:stable]">
      <div className={cn(detailWidth, "flex h-full items-center gap-1")}>
        {Predicate.isTagged(item, "AgentInput") ? (
          <RequestSource item={item} now={now} />
        ) : (
          <h2 className="truncate text-sm font-semibold" title={titleOf(item)}>
            {titleOf(item)}
          </h2>
        )}
        {children}
      </div>
    </header>
  )
}

function DetailShell(props: { children: ReactNode; buttons: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <div className={cn(detailWidth, "flex flex-col gap-5 py-6")}>{props.children}</div>
      </div>
      <footer className="border-t">
        <div className={cn(detailWidth, "flex min-h-14 flex-wrap items-center gap-2 py-3")}>
          {props.buttons}
        </div>
      </footer>
    </div>
  )
}

function RequestSource({ item, now }: DetailProps<InboxItem>) {
  const context = contextOf(item)

  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <ItemIcon item={item} className="size-4 shrink-0" />
      <span
        className={cn(
          "font-medium",
          Predicate.isTagged(item, "AgentInput") ? "truncate" : "wrap-anywhere",
        )}
        title={context}
      >
        {context}
      </span>
      <Waited since={item.since} now={now} />
      <Badge variant="outline" className="rounded-sm px-1.5 font-normal text-modified">
        {kindOf(item)}
      </Badge>
    </div>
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

function AgentInputDetail({ item }: { item: AgentInput }) {
  const answering = answerAgentInputAtom(item.id)
  const sent = useAtomValue(answering)
  const answer = useAtomSet(answering)
  const [draft, update] = useAnswerDraft(item.id, item.id)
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
      <div className="min-h-0 overflow-y-auto [scrollbar-gutter:stable]">
        <div className={cn(detailWidth, "flex flex-col gap-4 pt-6 pb-1")}>
          <h2 className="font-semibold whitespace-pre-wrap wrap-anywhere">{item.title}</h2>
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
                  <RadioGroupItem value={label} className="mt-px" onKeyDown={submitWithEnter} />
                  <span className="min-w-0 text-pretty wrap-anywhere">{label}</span>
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
            <AnswerField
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
              <p className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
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
      <RequestSource item={item} now={props.now} />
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
      <RequestSource item={item} now={props.now} />
      {details !== "" && (
        <p className="text-sm whitespace-pre-wrap text-pretty break-words">{details}</p>
      )}
    </DetailShell>
  )
}
