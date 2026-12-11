import * as React from "react"
import {
  AlertDialog as AlertDialogPrimitive,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent as AlertDialogContentPrimitive,
  AlertDialogDescription as AlertDialogDescriptionPrimitive,
  type AlertDialogProps,
  AlertDialogTitle as AlertDialogTitlePrimitive,
} from "@ui-sdk/react/alert-dialog"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { InBackground } from "@/inBackground"

type Styled<C extends React.ElementType> = Omit<React.ComponentProps<C>, "className"> & {
  className?: string
}

function AlertDialog({ open, ...props }: Omit<AlertDialogProps, "container">) {
  const background = React.use(InBackground)
  const shown = background ? false : open

  return (
    <AlertDialogPrimitive
      container={document.body}
      {...(shown !== undefined && { open: shown })}
      {...props}
    />
  )
}

function AlertDialogContent({ className, ...props }: Styled<typeof AlertDialogContentPrimitive>) {
  return (
    <>
      <AlertDialogBackdrop className="fixed inset-0 isolate z-50 bg-black/10 backdrop-motion supports-backdrop-filter:backdrop-blur-xs" />
      <AlertDialogContentPrimitive
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-xs -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-popover-foreground ring-1 ring-foreground/10 popup-motion outline-none sm:max-w-sm",
          className,
        )}
        {...props}
      />
    </>
  )
}

function AlertDialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn(
        "grid grid-rows-[auto_1fr] place-items-center gap-1.5 text-center sm:place-items-start sm:text-left",
        className,
      )}
      {...props}
    />
  )
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    />
  )
}

function AlertDialogTitle({ className, ...props }: Styled<typeof AlertDialogTitlePrimitive>) {
  return <AlertDialogTitlePrimitive className={cn("text-base font-medium", className)} {...props} />
}

function AlertDialogDescription({
  className,
  ...props
}: Styled<typeof AlertDialogDescriptionPrimitive>) {
  return (
    <AlertDialogDescriptionPrimitive
      className={cn(
        "text-sm text-balance text-muted-foreground md:text-pretty *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  )
}

function AlertDialogAction(props: React.ComponentProps<typeof Button>) {
  return <Button {...props} />
}

function AlertDialogCancel({
  variant = "outline",
  size = "default",
  ...props
}: React.ComponentProps<typeof AlertDialogClose> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return <AlertDialogClose render={<Button variant={variant} size={size} />} {...props} />
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
}
