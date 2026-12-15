import { useAtom } from "@effect/atom-react"
import type { ReactNode } from "react"
import { mergePauseAtom } from "./merges"

export function PauseAfterMerge(props: { children: ReactNode }) {
  const [{ waiting }, pause] = useAtom(mergePauseAtom)

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onPointerDown={() => {
        if (waiting) pause()
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col" inert={waiting}>
        {props.children}
      </div>
    </div>
  )
}
