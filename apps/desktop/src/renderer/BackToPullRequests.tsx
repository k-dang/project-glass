import { ArrowLeft } from "lucide-react"
import { Button } from "@/components/ui/button"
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
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Back to PRs"
        aria-keyshortcuts="Escape"
        title="Back to PRs (Esc)"
        onClick={props.onBack}
        disabled={disabled}
      >
        <ArrowLeft aria-hidden />
      </Button>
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
