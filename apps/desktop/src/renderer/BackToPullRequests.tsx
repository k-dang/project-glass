import { ArrowLeft } from "lucide-react"
import { Button } from "@/components/ui/button"
import { TooltipHint } from "@/components/ui/tooltip"
import { useShortcuts } from "./useShortcuts"

export function BackToPullRequests({
  disabled = false,
  ...props
}: {
  onBack: () => void
  disabled?: boolean
  iconOnly?: boolean
}) {
  useShortcuts([
    {
      key: "Escape",
      run: () => {
        if (!disabled) props.onBack()
      },
    },
  ])

  if (props.iconOnly)
    return (
      <TooltipHint content="Back to PRs (Esc)">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back to PRs"
          aria-keyshortcuts="Escape"
          onClick={props.onBack}
          disabled={disabled}
        >
          <ArrowLeft aria-hidden />
        </Button>
      </TooltipHint>
    )

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={props.onBack}
      disabled={disabled}
      aria-keyshortcuts="Escape"
      title="Back to PRs (Esc)"
    >
      Back to PRs
    </Button>
  )
}
