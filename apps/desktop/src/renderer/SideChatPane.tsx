import { useAtomSet, useAtomValue } from "@effect/atom-react"
import type { Thread } from "@glass/contracts"
import { MessagesSquare } from "lucide-react"
import { useEffect } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "cn"
import { shownSideChatAtom, sideChatsAtom, waitsOnUser } from "./sideChats"
import { threadAtoms, ThreadAtomsContext, useActiveTranscriptAtom } from "./thread"
import { threadColumn } from "./threadColumn"
import { endedTurnsStateAtom, FileLinks, useFileLinks } from "./ThreadFiles"
import { MarkTurnSeen, ThreadChat, TranscriptProblem } from "./ThreadChat"

export function SideChatPane(props: {
  threadId: string
  sideChat: Thread
  openFile: (path: string) => void
}) {
  const { sideChat } = props
  const setShown = useAtomSet(shownSideChatAtom(props.threadId))
  const atoms = threadAtoms(sideChat.id)
  const { endedTurns, loaded } = useAtomValue(endedTurnsStateAtom(useActiveTranscriptAtom(atoms)))
  const fileLinks = useFileLinks(sideChat.id, endedTurns, loaded, props.openFile)

  useEffect(() => {
    setShown(sideChat.id)

    return () => setShown(null)
  }, [setShown, sideChat.id])

  return (
    <ThreadAtomsContext value={atoms}>
      <MarkTurnSeen threadId={sideChat.id} hidden={false} />
      <TranscriptProblem />
      <FileLinks value={fileLinks}>
        <ThreadChat thread={sideChat} narrow />
      </FileLinks>
    </ThreadAtomsContext>
  )
}

export function WaitingSideChats(props: {
  threadId: string
  shown: string | null
  onOpen: (sideChatId: string) => void
}) {
  const sideChats = useAtomValue(sideChatsAtom(props.threadId))

  return sideChats
    .filter((listed) => waitsOnUser(listed) && listed.thread.id !== props.shown)
    .map(({ thread: { id } }) => (
      <output
        key={id}
        className={cn(threadColumn, "flex w-full items-center gap-2 px-6 pt-2 text-sm")}
      >
        <MessagesSquare aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">A side chat waits on you.</span>
        <Button
          variant="link"
          size="sm"
          className="h-auto shrink-0 p-0"
          onClick={() => props.onOpen(id)}
        >
          Open side chat
        </Button>
      </output>
    ))
}
