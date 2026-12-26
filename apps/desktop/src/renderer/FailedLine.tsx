import { CircleX } from "lucide-react"
import type { ReactNode } from "react"
import { TraceIcon, TraceLine } from "@/components/ui/trace"

export function FailedLine(props: { children: ReactNode }) {
  return (
    <TraceLine status="error" role="alert" className="items-start">
      <TraceIcon className="mt-0.5">
        <CircleX />
      </TraceIcon>
      <span className="min-w-0 whitespace-normal">{props.children}</span>
    </TraceLine>
  )
}
