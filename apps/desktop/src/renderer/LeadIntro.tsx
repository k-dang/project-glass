import { harnessDefinitions } from "@glass/contracts"
import { FolderGit2 } from "lucide-react"
import type { ReactNode } from "react"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { Mark } from "./leadMark"
import type { LeadThread } from "./Leads"
import { LeadName } from "./LeadUpdates"
import { placeIcons, placeNames, repositoryName } from "./threadsArea"
import { ThreadMarkdown } from "./TurnParts"

const greeting = (
  lead: LeadThread,
) => `I'm your Lead for one area of your work. I take what you ask for, file an Issue for each piece, start Threads to do it, and tell you only what needs you.

What should I look after, and what do you want to start on? A few things I can pick up right away:

- **Look after an area**: tell me what it covers, including which repositories, and how you like the work done, and I'll keep it in my Mandate.
- **Make a change**: describe it, and I'll follow a Thread through to a PR and bring it back for you to merge.
- **Answer a question**: ask where work stands or what ${lead.checkout === null ? "one of your repositories" : `\`${repositoryName(lead.checkout.repository)}\``} holds.`

function Fact(props: { icon: ReactNode; text: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 [&>svg]:size-3.5 [&>svg]:shrink-0">
      {props.icon}
      <span className="truncate">{props.text}</span>
    </span>
  )
}

export function LeadIntro(props: { lead: LeadThread }) {
  const { lead } = props
  const PlaceIcon = placeIcons[lead.place._tag]

  return (
    <section aria-label={`Meet ${lead.name}`} className="flex flex-col gap-8 pt-6 pb-4">
      <div className="flex flex-col items-center gap-3 text-center">
        <Mark mark={lead.lead.mark} className="size-16 rounded-xl [&>svg]:size-8" />
        <h2 className="text-xl font-semibold">{lead.name}</h2>
        <div className="flex max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <Fact
            icon={<FolderGit2 aria-hidden />}
            text={repositoryName(lead.checkout?.repository)}
          />
          <Fact icon={<PlaceIcon aria-hidden />} text={placeNames[lead.place._tag]} />
          <Fact
            icon={<AgentHarnessIcon harness={lead.harness} />}
            text={harnessDefinitions[lead.harness].name}
          />
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <LeadName lead={lead} />
        <ThreadMarkdown text={greeting(lead)} />
      </div>
    </section>
  )
}
