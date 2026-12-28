import { RegistryContext } from "@effect/atom-react"
import {
  AgentReview,
  CapturedContext,
  type GlassFeedbackRecorded,
  type GlassFeedbackBridge,
  type GlassFeedbackSubject,
  Tour,
} from "@glass/contracts"
import { Option, Schema } from "effect"
import { AsyncResult, type Atom, type AtomRegistry } from "effect/reactivity"
import { type FormEvent, useContext, useEffect, useEffectEvent, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { copyText } from "./clipboard"
import { fileName } from "./fileName"
import { capturedContextAtom } from "./globalChat"
import { submitOnShortcut } from "./submitShortcut"
import { agentReviewStates } from "./useAgentReview"
import { tourStates } from "./useTour"

const encodeContext = Schema.encodeSync(CapturedContext)

const encodeTour = Schema.encodeSync(Tour)

const encodeAgentReview = Schema.encodeSync(AgentReview)

const loaded = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) => Option.getOrNull(AsyncResult.value(registry.get(atom)))

const subjectOf = (registry: AtomRegistry.AtomRegistry): GlassFeedbackSubject => {
  const context = registry.get(capturedContextAtom)
  const pullRequest = context?._tag === "PullRequest" ? context.pullRequest : null

  const tour =
    pullRequest === null ? null : (loaded(registry, tourStates(pullRequest))?.tour ?? null)

  const review =
    pullRequest === null ? null : (loaded(registry, agentReviewStates(pullRequest))?.review ?? null)

  return {
    route: window.location.hash.replace(/^#/, "") || "/",
    context: context === null ? null : encodeContext(context),
    tour: tour === null ? null : encodeTour(tour),
    agentReview: review === null ? null : encodeAgentReview(review),
  }
}

interface Pending extends GlassFeedbackRecorded {
  readonly subject: GlassFeedbackSubject
}

const isGiveFeedbackShortcut = (event: KeyboardEvent) =>
  event.code === "Period" &&
  event.shiftKey &&
  (event.metaKey || event.ctrlKey) &&
  !event.altKey &&
  !event.repeat

export function GiveFeedback(props: { bridge: GlassFeedbackBridge }) {
  const { bridge } = props
  const registry = useContext(RegistryContext)
  const [pending, setPending] = useState<Pending | null>(null)
  const [note, setNote] = useState("")
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const feedbackInFlight = useRef<Pending | "recording" | null>(null)

  const record = useEffectEvent(async () => {
    if (feedbackInFlight.current !== null) return

    feedbackInFlight.current = "recording"
    const subject = subjectOf(registry)

    try {
      const captured = await bridge.record()
      const feedback = { ...captured, subject }
      feedbackInFlight.current = feedback
      setNote("")
      setPending(feedback)
    } catch (error) {
      feedbackInFlight.current = null
      toast({
        type: "error",
        title: "Couldn't record your feedback",
        description: String(error),
      })
    }
  })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isGiveFeedbackShortcut(event)) return

      event.preventDefault()
      void record()
    }

    window.addEventListener("keydown", onKeyDown, { capture: true })

    return () => window.removeEventListener("keydown", onKeyDown, { capture: true })
  }, [])

  const takePending = () => {
    const feedback = feedbackInFlight.current

    if (feedback === null || feedback === "recording") return null

    feedbackInFlight.current = null
    setPending(null)

    return feedback
  }

  const finish = async (withNote: string) => {
    const feedback = takePending()

    if (feedback === null) return

    try {
      const { id, subject } = feedback
      const folder = await bridge.finish({ id, note: withNote, subject })

      toast({
        type: "success",
        title: "Feedback saved",
        description: fileName(folder),
        action: {
          label: "Copy path",
          onAction: () => void copyText(folder, "Path copied"),
        },
      })
    } catch (error) {
      toast({
        type: "error",
        title: "Couldn't save your feedback",
        description: String(error),
      })
    }
  }

  const discard = () => {
    const feedback = takePending()

    if (feedback !== null) void bridge.discard(feedback.id)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void finish(note)
  }

  return (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && discard()}>
      <DialogContent initialFocus={() => noteRef.current} className="sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Give feedback on Glass</DialogTitle>
            <DialogDescription>
              The screenshot, logs and settings are captured. Say what's broken or what should
              change.
            </DialogDescription>
          </DialogHeader>
          {pending !== null && (
            <img
              src={pending.screenshot}
              alt="What Glass showed"
              className="max-h-56 w-full rounded-md border object-contain object-top"
            />
          )}
          <Textarea
            ref={noteRef}
            aria-label="Note"
            placeholder="The Tour overview is too long to read at a glance…"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={submitOnShortcut}
            className="min-h-24"
          />
          <DialogFooter>
            <Button type="button" variant="ghost" className="sm:mr-auto" onClick={discard}>
              Discard
            </Button>
            <Button type="button" variant="ghost" onClick={() => void finish("")}>
              Save without a note
            </Button>
            <Button type="submit" disabled={note.trim() === ""}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
