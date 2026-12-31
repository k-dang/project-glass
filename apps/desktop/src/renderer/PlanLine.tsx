import { useAtomSet } from "@effect/atom-react"
import { decisionSummary, type PresentedPlan } from "@glass/contracts"
import { Map as PlanIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { artifactViewAtom } from "./artifactView"

export function PlanLine({ planned: { threadId, asked } }: { planned: PresentedPlan }) {
  const show = useAtomSet(artifactViewAtom)

  return (
    <div className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
      <PlanIcon aria-hidden className="size-4 shrink-0 text-info" />
      <span className="shrink-0 font-medium">Plan</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {decisionSummary(asked.decision)}
      </span>
      <Button
        size="xs"
        variant="outline"
        onClick={() => show({ threadId, artifact: { kind: "decision", of: threadId } })}
      >
        Open plan
      </Button>
    </div>
  )
}
