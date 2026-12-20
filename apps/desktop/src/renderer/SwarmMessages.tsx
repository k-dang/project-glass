import { useAtom } from "@effect/atom-react"
import { nothingUnsent, type Swarm, type SwarmMessage, type SentMessage } from "@glass/contracts"
import { cn } from "cn"
import { Exit, Match } from "effect"
import { Atom } from "effect/reactivity"
import { Send } from "lucide-react"
import type { ReactNode } from "react"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { ChipSelect } from "./chips"
import { MessageBox } from "./MessageBox"
import { settledProblem } from "./problems"
import { joined, peerName, sendSwarmAtom, useRetryKey } from "./swarmArea"
import { threadColumn } from "./threadColumn"
import { ThreadMarkdown } from "./TurnParts"
import { UserMessage } from "./UserMessage"

const draftAtom = Atom.family((_id: string) =>
  Atom.make<{ composed: SentMessage; recipient: string | null }>({
    composed: nothingUnsent,
    recipient: null,
  }).pipe(Atom.keepAlive),
)

function Delivery({ swarm, message }: { swarm: Swarm; message: SwarmMessage }) {
  const waiting = message.deliveries.filter((d) => d.state !== "started")

  if (!waiting.length) return null

  return (
    <ul
      className={cn("mt-1 text-xs text-muted-foreground", message.author === null && "text-right")}
    >
      {waiting.map((d) => (
        <li
          key={d.id}
          className={cn("wrap-anywhere", d.state === "undelivered" && "text-destructive")}
        >
          {peerName(swarm, d.threadId)} ·{" "}
          {Match.value(d.state).pipe(
            Match.when("pending", () => "Sending…"),
            Match.when("queued", () => "Queued"),
            Match.orElse(() => `Undelivered. ${d.problem ?? ""}`),
          )}
        </li>
      ))}
    </ul>
  )
}

function Post({ swarm, message }: { swarm: Swarm; message: SwarmMessage }) {
  const author = swarm.members.find((m) => m.threadId === message.author)
  const to = message.recipient === null ? "Everyone" : peerName(swarm, message.recipient)

  return (
    <article className="py-2">
      {message.author === null ? (
        <UserMessage message={message.text} images={[]} label={`To ${to}`} />
      ) : (
        <>
          <div className="mb-1 flex items-center gap-1.5 text-xs font-medium">
            {author && <AgentHarnessIcon harness={author.harness} className="size-4" />}
            {author?.name ?? "Former peer"}
            {message.recipient !== null && (
              <span className="font-normal text-muted-foreground">to {to}</span>
            )}
          </div>
          <ThreadMarkdown text={message.text} />
        </>
      )}
      <Delivery swarm={swarm} message={message} />
    </article>
  )
}

export function SwarmHistory({
  swarm,
  messages,
  peers = false,
  children,
}: {
  swarm: Swarm
  messages: ReadonlyArray<SwarmMessage>
  peers?: boolean
  children?: ReactNode
}) {
  return (
    <MessageScrollerProvider autoScroll scrollEdgeThreshold={24} scrollMargin={16}>
      <section
        aria-label={peers ? "Peer messages" : "Shared conversation"}
        className="flex min-h-0 flex-1 flex-col"
      >
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport className="px-6 py-3">
            <MessageScrollerContent className={cn(threadColumn, "w-full wrap-anywhere")}>
              {children}
              {!peers && (
                <UserMessage message={swarm.objective} images={[]} label="Shared objective" />
              )}
              {messages.map((message) => (
                <MessageScrollerItem messageId={message.id} key={message.id} scrollAnchor={false}>
                  <Post swarm={swarm} message={message} />
                </MessageScrollerItem>
              ))}
              {messages.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {peers
                    ? "No peer messages yet."
                    : "Replies to you will appear here. Select a peer to see its work."}
                </p>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </section>
    </MessageScrollerProvider>
  )
}

export function SwarmReply({
  swarm,
  audience,
}: {
  swarm: Swarm
  audience: SwarmMessage["audience"]
}) {
  const scope = `${audience}:${swarm.id}`
  const members = swarm.members.filter(joined)
  const [draft, setDraft] = useAtom(draftAtom(scope))
  const [sent, send] = useAtom(sendSwarmAtom(scope), { mode: "promiseExit" })
  const request = useRetryKey(scope)
  const { recipient } = draft
  const target = members.find((m) => m.threadId === recipient)
  const missing = recipient !== null && target === undefined

  if (!swarm.on || !members.length)
    return (
      <p className="px-6 py-4 text-center text-sm text-muted-foreground">
        {swarm.on
          ? "No peers are currently joined. This swarm stays on until you turn it off."
          : "Swarm off. Running Turns can finish. Turning it on won’t restart work."}
      </p>
    )

  return (
    <MessageBox
      composed={draft.composed}
      setComposed={(update) =>
        setDraft((current) => ({ ...current, composed: update(current.composed) }))
      }
      label={audience === "peers" ? "Message peers" : "Message the swarm"}
      placeholder={
        missing
          ? "Choose a recipient…"
          : target
            ? `Message ${target.name}…`
            : "Message all joined peers…"
      }
      textOnly
      holdUntilAccepted
      blocked={sent.waiting || missing}
      problem={settledProblem(sent, "Couldn't send the message")}
      notice={
        missing && (
          <p className="text-xs text-modified">
            That peer left. Choose who should get this message.
          </p>
        )
      }
      send={async ({ message }) => {
        const post = { audience, recipient, text: message }
        const exit = await send({ id: swarm.id, messageId: request.forInput(post), ...post })

        if (Exit.isFailure(exit)) return false
        request.accepted()

        return true
      }}
      steer={null}
      recall={null}
      onStop={null}
      pickers={
        <ChipSelect
          label={audience === "peers" ? "Send peer message to" : "Send to"}
          icon={<Send aria-hidden />}
          value={recipient ?? "all"}
          disabled={sent.waiting}
          items={[
            { value: "all", label: "Everyone" },
            ...members.map((member) => ({ value: member.threadId, label: member.name })),
          ]}
          placeholder="Choose a peer"
          onValueChange={(value) =>
            setDraft((current) => ({ ...current, recipient: value === "all" ? null : value }))
          }
        />
      }
    />
  )
}
