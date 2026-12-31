import * as React from "react"
import {
  createDialogController,
  Dialog as DialogPrimitive,
  DialogBackdrop,
  DialogClose,
  DialogContent as DialogContentPrimitive,
  DialogDescription as DialogDescriptionPrimitive,
  type DialogProps,
  DialogTitle as DialogTitlePrimitive,
  DialogTrigger,
} from "@ui-sdk/react/dialog"
import { cn } from "cn"
import { backdropClass } from "@/components/ui/popup"
import type { Styled } from "@/components/ui/styled"

import { Button } from "@/components/ui/button"
import { InBackground } from "@/inBackground"
import { XIcon } from "lucide-react"

function Dialog({ controller, ...props }: Omit<DialogProps, "container">) {
  const background = React.use(InBackground)
  const [ownController] = React.useState(() => createDialogController())
  const dialog = controller ?? ownController
  const controlled = props.open !== undefined

  React.useLayoutEffect(() => {
    if (background && !controlled) dialog.close()
  }, [background, controlled, dialog])

  return (
    <DialogPrimitive
      container={document.body}
      controller={dialog}
      {...props}
      {...(background && controlled && { open: false })}
    />
  )
}

function DialogContent<Payload = unknown>({
  className,
  children,
  showCloseButton = true,
  showOverlay = true,
  instant = false,
  ...props
}: Styled<typeof DialogContentPrimitive<Payload>> & {
  showCloseButton?: boolean
  showOverlay?: boolean
  instant?: boolean
}) {
  const close = showCloseButton && (
    <DialogClose
      render={<Button variant="ghost" className="absolute top-2 right-2" size="icon-sm" />}
    >
      <XIcon />
      <span className="sr-only">Close</span>
    </DialogClose>
  )

  return (
    <>
      {showOverlay && (
        <DialogBackdrop data-instant={instant || undefined} className={backdropClass} />
      )}
      <DialogContentPrimitive<Payload>
        data-instant={instant || undefined}
        className={cn(
          "fixed top-[round(50%,1px)] left-[round(50%,1px)] z-50 grid w-full max-w-[calc(100%-2rem)] grid-cols-[minmax(0,1fr)] translate-x-[round(-50%,1px)] translate-y-[round(-50%,1px)] gap-4 rounded-xl bg-popover [--shimmer-surface:var(--popover)] p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 popup-motion outline-none sm:max-w-sm",
          className,
        )}
        {...props}
      >
        {/* oxlint-disable-next-line anti-slop/no-runtime-typeof -- ui-sdk content children are nodes or a render function. */}
        {typeof children === "function" ? (
          (state) => (
            <>
              {children(state)}
              {close}
            </>
          )
        ) : (
          <>
            {children}
            {close}
          </>
        )}
      </DialogContentPrimitive>
    </>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="dialog-header" className={cn("flex flex-col gap-2", className)} {...props} />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && <DialogClose render={<Button variant="outline" />}>Close</DialogClose>}
    </div>
  )
}

function DialogTitle({ className, ...props }: Styled<typeof DialogTitlePrimitive>) {
  return (
    <DialogTitlePrimitive
      className={cn("text-base leading-none font-medium", className)}
      {...props}
    />
  )
}

function DialogDescription({ className, ...props }: Styled<typeof DialogDescriptionPrimitive>) {
  return (
    <DialogDescriptionPrimitive
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  )
}

export {
  createDialogController,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
}
