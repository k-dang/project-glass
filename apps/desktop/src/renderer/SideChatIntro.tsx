import { MessagesSquare } from "lucide-react"

export function SideChatIntro() {
  return (
    <section
      aria-label="About this side chat"
      className="flex flex-col items-center gap-2 px-4 pt-6 pb-4 text-center text-sm text-muted-foreground"
    >
      <MessagesSquare aria-hidden className="size-5" />
      <p className="max-w-sm text-pretty">
        The agent here starts from a copy of the Thread's conversation, up to its last finished
        Turn. Ask it about the work without interrupting the Thread. It works in the same folder.
      </p>
    </section>
  )
}
