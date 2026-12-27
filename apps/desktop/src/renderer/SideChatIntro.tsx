import { useAtomValue } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { MessagesSquare } from "lucide-react"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { threadsAtom } from "./threadsArea"

export function SideChatIntro(props: { threadId: string }) {
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const name = threads.find(({ id }) => id === props.threadId)?.name ?? "the Thread"

  return (
    <section
      aria-label="About this side chat"
      className="flex flex-col items-center gap-2 px-4 pt-6 pb-4 text-center text-sm text-muted-foreground"
    >
      <p className="flex max-w-full items-center gap-1.5">
        <MessagesSquare aria-hidden className="size-4 shrink-0" />
        <span className="shrink-0">Context from</span>
        <Link
          to="/threads/$threadId"
          params={{ threadId: props.threadId }}
          className="truncate rounded-sm font-medium text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {name}
        </Link>
      </p>
      <p className="max-w-sm text-pretty">
        The agent here starts from a copy of the Thread's conversation, up to its last finished
        Turn, and is told what a running Turn has done so far. Ask it about the work without
        interrupting the Thread. It works in the same folder.
      </p>
    </section>
  )
}
