import {
  Toast,
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  toast,
  type ToastType,
} from "@ui-sdk/react/toast"
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"
import type { ReactNode } from "react"
import { Button } from "@ui-sdk/react/button"
import { buttonVariants } from "@/components/ui/button"

const icons: Record<ToastType, ReactNode | null> = {
  success: <CircleCheckIcon className="text-added" aria-hidden="true" />,
  info: <InfoIcon aria-hidden="true" />,
  warning: <TriangleAlertIcon className="text-modified" aria-hidden="true" />,
  error: <OctagonXIcon className="text-destructive" aria-hidden="true" />,
  loading: <Loader2Icon className="animate-spin" aria-hidden="true" />,
  default: null,
}

const toastClassName = [
  "group/toast pointer-events-auto absolute right-0 bottom-0 z-[calc(1000-var(--toast-index))] w-full origin-bottom rounded-xl border bg-popover text-popover-foreground shadow-lg will-change-transform outline-none select-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
  "[--gap:0.75rem] [--sx:var(--toast-swipe-x,0px)] [--sy:var(--toast-swipe-y,0px)] [--height:var(--toast-front-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--sy))] [--peek:0.75rem] [--scale:calc(max(0,1-(var(--toast-index)*0.1)))] [--shrink:calc(1-var(--scale))]",
  "h-(--height) [transform:translateX(var(--sx))_translateY(calc(var(--sy)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))] [transition:transform_200ms_var(--ease-out),opacity_200ms_var(--ease-out)] data-ending-style:duration-150 data-swiping:transition-none motion-reduce:[transition-property:opacity] motion-reduce:data-starting-style:opacity-0 motion-reduce:data-ending-style:opacity-0",
  "data-[type=error]:border-destructive/35 data-[type=error]:bg-[color-mix(in_oklab,var(--destructive)_10%,var(--popover))]",
  "after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
  "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--sx))_translateY(var(--offset-y))]",
  "data-starting-style:[transform:translateY(150%)]",
  "[&[data-ending-style]:not([data-swipe-direction])]:[transform:translateY(150%)]",
  "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--sy)+150%))]",
  "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--sx)-150%))_translateY(var(--offset-y))]",
  "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--sx)+150%))_translateY(var(--offset-y))]",
  "data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--sy)-150%))]",
].join(" ")

function Toaster() {
  return (
    <ToastRegion className="pointer-events-none fixed inset-x-4 top-auto bottom-4 z-50 m-0 mx-auto h-0 w-auto max-w-sm overflow-visible border-0 bg-transparent p-0 outline-none sm:right-4 sm:left-auto sm:mx-0 sm:w-full">
      {(item) => {
        return (
          <Toast className={toastClassName}>
            <div className="flex h-full items-center gap-3 overflow-hidden p-4 transition-opacity duration-150 ease-out group-not-data-front/toast:group-not-data-expanded/toast:opacity-0">
              {item.type !== undefined && icons[item.type] !== null && (
                <span className="shrink-0 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4">
                  {icons[item.type]}
                </span>
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <ToastTitle className="text-sm font-medium" />
                <ToastDescription className="text-sm text-muted-foreground" />
              </div>
              <ToastAction
                render={
                  <Button
                    data-slot="button"
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  />
                }
              />
              <ToastClose
                aria-label="Close toast"
                render={
                  <Button
                    data-slot="button"
                    className={buttonVariants({
                      variant: "ghost",
                      size: "icon-sm",
                      className:
                        "relative text-muted-foreground after:absolute after:-inset-2 after:content-[''] hover:text-foreground",
                    })}
                  />
                }
              >
                <XIcon aria-hidden="true" />
              </ToastClose>
            </div>
          </Toast>
        )
      }}
    </ToastRegion>
  )
}

export { Toaster, toast }
