import { CollapsiblePanel } from "@ui-sdk/react/collapsible"
import { type ComponentProps, createContext, use } from "react"

export {
  Collapsible,
  CollapsibleTrigger,
  createCollapsibleController,
} from "@ui-sdk/react/collapsible"

export const RevealsHidden = createContext(false)

export function CollapsibleContent(props: ComponentProps<typeof CollapsiblePanel>) {
  return <CollapsiblePanel hiddenUntilFound={use(RevealsHidden)} {...props} />
}
