import { cn } from "cn"
import { createContext, type ReactNode } from "react"

export const InBackground = createContext(false)

export function KeptView(props: { shown: boolean; children: ReactNode }) {
  const background = !props.shown

  return (
    // WARNING: background views stack over the shown one; inert is what lets clicks through to it.
    <div
      inert={background}
      aria-hidden={background}
      className={cn("absolute inset-0 flex flex-col", background && "[content-visibility:hidden]")}
    >
      <InBackground value={background}>{props.children}</InBackground>
    </div>
  )
}
