import type * as React from "react"

export type Styled<C extends React.ElementType, Also extends string = never> = Omit<
  React.ComponentProps<C>,
  "className" | Also
> & { className?: string }
