import { useAtomSet } from "@effect/atom-react"
import type { QueuedMessage } from "@glass/contracts"
import { cn } from "cn"
import { ArrowUp, X } from "lucide-react"
import { useState } from "react"
import {
  QueueItem,
  QueueItemAction,
  QueueItemActions,
  QueueItemAttachment,
  QueueItemContent,
  QueueItemRow,
  QueueList,
} from "@/components/ui/queue"
import { SentFeedback } from "./FeedbackNotes"
import { createImageViewer, ImageViewer } from "./ImageViewer"
import { MessageText, readableText } from "./Mentions"
import { Attachment } from "./MessageBox"
import { useThreadAtoms } from "./thread"
import { threadColumn } from "./threadColumn"
import { sentFrom } from "./UserMessage"

export function QueuedMessages(props: {
  queued: ReadonlyArray<QueuedMessage>
  sending: ReadonlyArray<QueuedMessage>
  running: boolean
}) {
  const atoms = useThreadAtoms()
  const cancel = useAtomSet(atoms.cancelQueued)
  const sendNow = useAtomSet(atoms.sendQueued)
  const [viewer] = useState(createImageViewer)

  return (
    <section aria-label="Queued messages" className={cn(threadColumn, "flex flex-col gap-1 pt-2")}>
      <p className="text-xs text-muted-foreground">
        {props.running
          ? "Queued · Starts when the agent finishes"
          : "Queued · Waiting until you send"}
      </p>
      <QueueList>
        {[...props.queued, ...props.sending].map((queued) => {
          const feedbackOnly = queued.message === ""

          const readable = feedbackOnly
            ? "Feedback notes without a message"
            : readableText(queued.message)

          return (
            <QueueItem key={queued.id} aria-label={readable}>
              <QueueItemRow>
                <QueueItemContent>
                  {feedbackOnly ? readable : <MessageText text={queued.message} />}
                  {queued.context !== null && (
                    <span className="block text-xs text-muted-foreground">
                      {sentFrom(queued.context)}
                    </span>
                  )}
                </QueueItemContent>
                {!props.sending.includes(queued) && (
                  <QueueItemActions>
                    {!props.running && (
                      <QueueItemAction
                        aria-label={`Send now: ${readable}`}
                        onClick={() => sendNow(queued.id)}
                      >
                        <ArrowUp />
                      </QueueItemAction>
                    )}
                    <QueueItemAction
                      aria-label={`Cancel: ${readable}`}
                      onClick={() => cancel(queued.id)}
                    >
                      <X />
                    </QueueItemAction>
                  </QueueItemActions>
                )}
              </QueueItemRow>
              {queued.feedback.length > 0 && <SentFeedback feedback={queued.feedback} />}
              {queued.images.length > 0 && (
                <QueueItemAttachment>
                  {queued.images.map((_, index) => (
                    <Attachment
                      key={index}
                      images={queued.images}
                      index={index}
                      viewer={viewer}
                      className="size-8 rounded border object-cover"
                    />
                  ))}
                </QueueItemAttachment>
              )}
            </QueueItem>
          )
        })}
      </QueueList>
      <ImageViewer controller={viewer} />
    </section>
  )
}
