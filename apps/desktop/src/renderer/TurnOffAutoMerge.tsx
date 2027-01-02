import { useAtom } from "@effect/atom-react"
import type { PullRequest } from "@glass/contracts"
import { Exit } from "effect"
import { Atom } from "effect/reactivity"
import { LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { PopoverDescription } from "@/components/ui/popover"
import { toast } from "@/components/ui/toast"
import { Backend, backendRuntime } from "./backend"
import { problemOf } from "./problems"

const turnOffAtom = Atom.family((pullRequestId: string) =>
  backendRuntime
    .fn(() => Backend.use((backend) => backend.TurnOffAutoMerge({ pullRequestId })))
    .pipe(Atom.keepAlive),
)

export function TurnOffAutoMerge(props: {
  pullRequest: Pick<PullRequest, "id" | "ref">
  onTurnedOff: () => void
}) {
  const { id, ref } = props.pullRequest
  const [{ waiting: sending }, send] = useAtom(turnOffAtom(id), { mode: "promiseExit" })

  const turnOff = async () => {
    const exit = await send()

    if (Exit.isFailure(exit)) {
      const problem = problemOf(exit.cause)

      toast({
        type: "error",
        title: `${problem.title} (#${ref.number})`,
        description: problem.detail,
      })

      return
    }

    toast({ type: "success", title: `Auto-merge off #${ref.number}` })
    props.onTurnedOff()
  }

  return (
    <div className="flex flex-col items-start gap-2 px-1.5 pb-1">
      <PopoverDescription>
        GitHub merges this PR once required checks and Reviews pass.
      </PopoverDescription>
      <Button variant="outline" size="sm" disabled={sending} onClick={() => void turnOff()}>
        {sending && <LoaderCircle data-icon="inline-start" className="animate-spin" aria-hidden />}
        {sending ? "Turning off auto-merge…" : "Turn off auto-merge"}
      </Button>
    </div>
  )
}
