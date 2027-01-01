import {
  type DecisionAnswered,
  type QuestionAnswered,
  type MessageContext,
  type FeedbackNote,
  type Image,
  shortSha,
  referenceText,
} from "@glass/contracts"
import { cn } from "cn"
import { Match } from "effect"
import { useState } from "react"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Message, MessageContent } from "@/components/ui/message"
import { MessageText } from "./Mentions"
import { createImageViewer, ImageViewer } from "./ImageViewer"
import { Attachment } from "./MessageBox"
import { SentFeedback } from "./FeedbackNotes"

export function AttachedImages(props: {
  images: ReadonlyArray<Image>
  compact?: boolean
  className?: string
}) {
  const [viewer] = useState(createImageViewer)

  return (
    props.images.length > 0 && (
      <div className={cn("flex flex-wrap gap-2", props.className)}>
        {props.images.map((_, index) => (
          <Attachment
            key={index}
            images={props.images}
            index={index}
            viewer={viewer}
            className={
              props.compact
                ? "size-8 rounded border object-cover"
                : "max-h-40 max-w-60 rounded-lg border object-contain"
            }
          />
        ))}
        <ImageViewer controller={viewer} />
      </div>
    )
  )
}

type SentFrom = Exclude<MessageContext, typeof DecisionAnswered.Type | typeof QuestionAnswered.Type>

export const contextLabel = (context: SentFrom) =>
  Match.value(context).pipe(
    Match.tagsExhaustive({
      PullRequest: ({ pullRequest, revision }) =>
        `${referenceText(pullRequest)} at ${shortSha(revision.head)}`,
      Thread: ({ name }) => name,
      AgentMessage: ({ sender }) => sender,
      StartedByLead: ({ lead }) => lead,
    }),
  )

export const sentFrom = (context: MessageContext | null) =>
  Match.value(context).pipe(
    Match.when(null, () => undefined),
    Match.tag("DecisionAnswered", () => undefined),
    Match.tag("QuestionAnswered", ({ lead }) =>
      lead === undefined ? "Answer" : `Answer from ${lead}`,
    ),
    Match.orElse((from) => `From ${contextLabel(from)}`),
  )

export function UserMessage(props: {
  message: string
  images: ReadonlyArray<Image>
  feedback?: ReadonlyArray<FeedbackNote>
  label?: string | undefined
  waiting?: boolean
  compact?: boolean
}) {
  const compact = props.compact ?? false
  const feedback = props.feedback ?? []

  return (
    <Message align="end">
      <MessageContent>
        {props.label !== undefined && (
          <span className="self-end text-xs text-muted-foreground">{props.label}</span>
        )}
        <AttachedImages images={props.images} compact={compact} className="justify-end" />
        {props.message !== "" && (
          <Bubble align="end" variant={props.waiting === true ? "outline" : "muted"}>
            <BubbleContent
              className={cn("whitespace-pre-wrap", props.waiting === true && "border-dashed")}
            >
              <div className={cn(compact && "line-clamp-3")}>
                <MessageText text={props.message} />
              </div>
            </BubbleContent>
          </Bubble>
        )}
        {feedback.length > 0 && (
          <SentFeedback feedback={feedback} className="w-full max-w-xl self-end" />
        )}
      </MessageContent>
    </Message>
  )
}
