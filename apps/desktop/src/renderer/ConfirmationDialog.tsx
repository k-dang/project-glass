import type { ReactNode } from "react"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"

export function ConfirmationDialog(props: {
  open: boolean
  title: string
  description: string
  confirmLabel: string
  confirmDisabled?: boolean
  pending?: boolean
  confirmVariant?: "default" | "destructive"
  onConfirm: () => void
  onCancel: () => void
  children?: ReactNode
}) {
  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !props.pending) props.onCancel()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {props.children}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={props.pending ?? false}>Cancel</AlertDialogCancel>
          <Button
            variant={props.confirmVariant ?? "destructive"}
            disabled={props.pending || props.confirmDisabled || false}
            onClick={props.onConfirm}
          >
            {props.confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
