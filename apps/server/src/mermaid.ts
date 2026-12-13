import { Predicate } from "effect"
import { type DiagramType, render } from "pele"

export const drawWithPele = (
  mermaid: string,
): { readonly type: DiagramType } | { readonly problem: string } => {
  try {
    return { type: render(mermaid).type }
  } catch (error) {
    return { problem: Predicate.isError(error) ? error.message : String(error) }
  }
}
