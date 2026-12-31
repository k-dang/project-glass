import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { isLocalFolder, type Lead, LeadColor, LeadMark } from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { Data, Exit, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Plus } from "lucide-react"
import { useContext, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { MarkPicker } from "./leadMark"
import { ProblemAlert } from "./ProblemAlert"
import { type Problem, problemOf } from "./problems"
import { type Setup, ThreadSetup } from "./ThreadSetup"
import { createLead, threadsAtom } from "./threadsArea"

export const newLeadOpenAtom = Atom.make(false)

type Start = Data.TaggedEnum<{
  Draft: {}
  Starting: {}
  Failed: { readonly problem: Problem }
}>

const Start = Data.taggedEnum<Start>()

const drafting = Start.Draft()

export function NewLeadButton() {
  const setOpen = useAtomSet(newLeadOpenAtom)

  return (
    <Button variant="ghost" size="icon-xs" aria-label="New Lead" onClick={() => setOpen(true)}>
      <Plus aria-hidden />
    </Button>
  )
}

export function NewLeadDialog() {
  const [open, setOpen] = useAtom(newLeadOpenAtom)
  const [repository, setRepository] = useState<string>()
  const [start, setStart] = useState<Start>(drafting)

  const close = () => {
    setOpen(false)
    setRepository(undefined)
    setStart(drafting)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !Start.$is("Starting")(start)) close()
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New Lead</DialogTitle>
          <DialogDescription>
            A Thread you keep for one area of your work. It starts Threads for what you ask and
            tells you only what needs you. Tell it what to look after, and in which repositories, in
            your first message.
          </DialogDescription>
        </DialogHeader>
        <ThreadSetup
          repository={repository}
          onRepositoryChange={setRepository}
          startsWithoutRepository
        >
          {(setup) => <Fields setup={setup} start={start} onStart={setStart} onClose={close} />}
        </ThreadSetup>
      </DialogContent>
    </Dialog>
  )
}

const firstFree = <A,>(all: readonly [A, ...ReadonlyArray<A>], used: ReadonlyArray<A>) =>
  all.find((one) => !used.includes(one)) ?? all[0]

function Fields(props: {
  setup: Setup
  start: Start
  onStart: (start: Start) => void
  onClose: () => void
}) {
  const { setup, onStart } = props
  const navigate = useNavigate()
  const registry = useContext(RegistryContext)
  const [name, setName] = useState("")
  const [chosenLook, setChosenLook] = useState<Lead | null>(null)

  const used = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => []).flatMap(
    ({ lead }) => (lead === null ? [] : [lead]),
  )

  const look = chosenLook ?? {
    mark: firstFree(
      LeadMark.literals,
      used.map(({ mark }) => mark),
    ),
    color: firstFree(
      LeadColor.literals,
      used.map(({ color }) => color),
    ),
  }

  const startLead = async () => {
    if (setup.input === null) return

    onStart(Start.Starting())

    const exit = await createLead(registry, {
      ...setup.input,
      name: name.trim(),
      lead: look,
    })

    if (Exit.isFailure(exit)) {
      onStart(Start.Failed({ problem: problemOf(exit.cause) }))

      return
    }

    props.onClose()
    void navigate({ to: "/threads/$threadId", params: { threadId: exit.value.id } })
  }

  const starting = Start.$is("Starting")(props.start)
  const problem = (Start.$is("Failed")(props.start) ? props.start.problem : null) ?? setup.problem

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2.5">
          <MarkPicker
            lead={look}
            label="Choose a mark"
            onChange={(change) => setChosenLook({ ...look, ...change })}
            className="size-9 [&>svg]:size-5"
          />
          <Input
            aria-label="Lead name"
            placeholder="Name it after its area, such as Settings"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div aria-label="Where it works" className="flex min-w-0 flex-wrap items-center gap-1">
          {setup.chips}
        </div>
        {setup.repository && isLocalFolder(setup.repository) && (
          <p className="text-sm text-muted-foreground">{setup.where.describe(setup.repository)}</p>
        )}
      </div>
      {problem !== null && <ProblemAlert problem={problem} />}
      <DialogFooter className="items-center sm:justify-between">
        <div aria-label="Its agent" className="flex min-w-0 flex-wrap items-center gap-1">
          {setup.pickers}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" disabled={starting} onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            disabled={starting || setup.input === null || name.trim() === ""}
            onClick={() => void startLead()}
          >
            Start Lead
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}
