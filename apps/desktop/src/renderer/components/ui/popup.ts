import type * as React from "react"

export type Styled<C extends React.ElementType, Also extends string = never> = Omit<
  React.ComponentProps<C>,
  "className" | Also
> & { className?: string }

export const backdropClass =
  "fixed inset-0 isolate z-50 bg-black/10 backdrop-motion supports-backdrop-filter:backdrop-blur-xs"
