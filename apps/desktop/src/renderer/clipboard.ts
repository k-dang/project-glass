import { toast } from "@/components/ui/toast"

export const copyText = async (text: string, copiedTitle: string) => {
  try {
    await navigator.clipboard.writeText(text)
    toast({ type: "success", title: copiedTitle, duration: 2500 })

    return true
  } catch {
    toast({ type: "error", title: "Couldn't copy to the clipboard" })

    return false
  }
}
