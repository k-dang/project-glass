import { useAtomSet, useAtomValue } from "@effect/atom-react"
import type { QueuedMessage } from "@glass/contracts"
import { cn } from "cn"
import { Predicate } from "effect"
import { ArrowUp, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { readableText } from "./Mentions"
import { shortcutLabel } from "./shortcutLabel"
import { useThreadAtoms } from "./thread"
import { threadColumn } from "./threadColumn"
import { sentFrom, UserMessage } from "./UserMessage"

export const isArriving = ({ context }: QueuedMessage, running: boolean) =>
  running && Predicate.isTagged(context, "QuestionAnswered")

export function QueuedMessages(props: {
  queued: ReadonlyArray<QueuedMessage>
  sending: ReadonlyArray<QueuedMessage>
  running: boolean
  canSendNow: (queued: QueuedMessage) => boolean
  shortcutFor: QueuedMessage | undefined
}) {
  const atoms = useThreadAtoms()
  const cancel = useAtomSet(atoms.cancelQueued)
  const sendNow = useAtomSet(atoms.sendQueued)
  const sending = useAtomValue(atoms.sendQueued).waiting
  const messages = [...props.queued, ...props.sending]
  const sendLabel = props.running ? "Steer" : "Send now"

  return (
    <section aria-label="Queued messages" className={cn(threadColumn, "flex flex-col gap-1 pt-2")}>
      <p className="self-end text-xs text-muted-foreground">
        {messages.every((queued) => isArriving(queued, props.running))
          ? "On its way to the agent"
          : props.running
            ? "Queued · Starts when the agent finishes"
            : "Queued · Waiting until you send"}
      </p>
      <ul className="flex max-h-60 flex-col gap-2 overflow-y-auto">
        {messages.map((queued) => {
          const readable =
            queued.message === ""
              ? "Feedback notes without a message"
              : readableText(queued.message)

          return (
            <li
              key={queued.id}
              aria-label={readable}
              className="flex shrink-0 flex-col items-end gap-1"
            >
              <UserMessage
                compact
                waiting
                label={sentFrom(queued.context)}
                message={queued.message}
                images={queued.images}
                feedback={queued.feedback}
              />
              {!props.sending.includes(queued) && !isArriving(queued, props.running) && (
                <div className="flex items-center gap-1 text-muted-foreground">
                  {props.canSendNow(queued) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={`${sendLabel}: ${readable}`}
                      disabled={sending}
                      onClick={() => sendNow(queued.id)}
                    >
                      <ArrowUp />
                      {sendLabel}
                      {queued === props.shortcutFor && <Kbd>{shortcutLabel("↵")}</Kbd>}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Cancel: ${readable}`}
                    onClick={() => cancel(queued.id)}
                  >
                    <X />
                  </Button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
