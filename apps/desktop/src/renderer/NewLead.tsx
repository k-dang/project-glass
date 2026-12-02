import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { LeadMark, MAX_NOTE_CHARS } from "@glass/contracts"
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
import { InputGroup, InputGroupAddon } from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import { Suggestion, Suggestions } from "@/components/ui/suggestion"
import { Textarea } from "@/components/ui/textarea"
import { TooltipHint } from "@/components/ui/tooltip"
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

interface Example {
  readonly label: string
  readonly name: string
  readonly mandate: string
}

const examplesFor = (repo: string): ReadonlyArray<Example> => [
  {
    label: "One repository and its CI",
    name: repo,
    mandate: `The ${repo} repository: its README, its CI and its dependencies. Take on what I ask for there and fix what you find broken. Releases stay with me.`,
  },
  {
    label: "A product surface",
    name: "Settings",
    mandate:
      "The Settings screens and their tests. Take on what I ask for there. Leave storage and anything outside Settings to me.",
  },
  {
    label: "Research and write-ups",
    name: "Research",
    mandate:
      "Questions I want answered from primary sources, written up as notes. Start Threads to read and report; never change code.",
  },
]

export function NewLeadButton() {
  const setOpen = useAtomSet(newLeadOpenAtom)

  return (
    <TooltipHint content="New Lead" side="bottom">
      <Button variant="ghost" size="icon-xs" aria-label="New Lead" onClick={() => setOpen(true)}>
        <Plus aria-hidden />
      </Button>
    </TooltipHint>
  )
}

export function NewLeadDialog() {
  const [open, setOpen] = useAtom(newLeadOpenAtom)
  const [repository, setRepository] = useState<string>()
  const [start, setStart] = useState<Start>(drafting)

  const close = () => {
    setOpen(false)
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
            tells you only what needs you.
          </DialogDescription>
        </DialogHeader>
        <ThreadSetup repository={repository} onRepositoryChange={setRepository}>
          {(setup) => <Fields setup={setup} start={start} onStart={setStart} onClose={close} />}
        </ThreadSetup>
      </DialogContent>
    </Dialog>
  )
}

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
  const [mandate, setMandate] = useState("")
  const [chosenMark, setChosenMark] = useState<LeadMark | null>(null)

  const used = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => []).flatMap(
    ({ lead }) => (lead === null ? [] : [lead.mark]),
  )

  const mark =
    chosenMark ?? LeadMark.literals.find((free) => !used.includes(free)) ?? LeadMark.literals[0]

  const startLead = async () => {
    if (setup.input === null) return

    onStart(Start.Starting())

    const exit = await createLead(registry, {
      ...setup.input,
      name: name.trim(),
      mark,
      mandate: mandate.trim(),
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
            mark={mark}
            label="Choose a mark"
            onChange={setChosenMark}
            className="size-9 [&>svg]:size-5"
          />
          <Input
            aria-label="Lead name"
            placeholder="Name it after its area, such as Settings"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="new-lead-mandate">Mandate</Label>
          <InputGroup className="has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-3 has-[textarea:focus-visible]:ring-ring/50">
            <Textarea
              id="new-lead-mandate"
              className="min-h-24 border-0 bg-transparent font-normal shadow-none focus-visible:ring-0 dark:bg-transparent"
              placeholder="What this Lead looks after, and what it leaves to you"
              maxLength={MAX_NOTE_CHARS}
              value={mandate}
              onChange={(event) => setMandate(event.target.value)}
            />
            <InputGroupAddon
              align="block-end"
              aria-label="Where it works"
              className="@container gap-0.5 border-t px-1 pt-1 pb-1 font-normal [&>button]:min-w-0"
            >
              {setup.chips}
              <span className="flex-1" />
              {setup.pickers}
            </InputGroupAddon>
          </InputGroup>
        </div>
        {setup.repository !== undefined && (
          <Suggestions className="gap-1.5">
            {examplesFor(setup.repository.repo).map((example) => (
              <Suggestion
                key={example.label}
                className="h-6 text-xs"
                onClick={() => {
                  setMandate(example.mandate)

                  if (name.trim() === "") setName(example.name)
                }}
              >
                {example.label}
              </Suggestion>
            ))}
          </Suggestions>
        )}
        <p className="text-xs text-muted-foreground">
          The Threads it starts ask you no less than it does.
        </p>
      </div>
      {problem !== null && <ProblemAlert problem={problem} />}
      <DialogFooter>
        <Button variant="outline" disabled={starting} onClick={props.onClose}>
          Cancel
        </Button>
        <Button
          disabled={
            starting ||
            setup.blocked ||
            setup.input === null ||
            name.trim() === "" ||
            mandate.trim() === ""
          }
          onClick={() => void startLead()}
        >
          Start Lead
        </Button>
      </DialogFooter>
    </>
  )
}
