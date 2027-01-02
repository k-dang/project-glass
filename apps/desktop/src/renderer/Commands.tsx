import { type AgentCommand, skillReferences } from "@glass/contracts"
import { Extension } from "@tiptap/core"
import { type Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { type Editor } from "@tiptap/react"
import { useLayoutEffect, useMemo } from "react"
import { CHIP } from "./composerDocument"
import { type Choice, type PickerSource } from "./composerPicker"

export const messageStart = (doc: ProseMirrorNode) => {
  let at = 0

  for (const block of doc.children) {
    const text = block.textBetween(0, block.content.size, undefined, CHIP)
    const blank = /^\s*/.exec(text)?.[0].length ?? 0

    if (blank < text.length) return { text: text.slice(blank), from: at + 1 + blank }

    at += block.nodeSize
  }

  return null
}

export const leadingCommand = (doc: ProseMirrorNode, names: Pick<ReadonlySet<string>, "has">) => {
  const start = messageStart(doc)
  const name = start === null ? undefined : /^\/(\S+)/.exec(start.text)?.[1]

  return start !== null && name !== undefined && names.has(name)
    ? { name, from: start.from, to: start.from + 1 + name.length }
    : null
}

const referencedSkills = (doc: ProseMirrorNode, names: Pick<ReadonlySet<string>, "has">) => {
  const found: Array<{ name: string; from: number; to: number }> = []

  doc.forEach((block, at) => {
    const text = block.textBetween(0, block.content.size, undefined, CHIP)

    for (const { name, start, end } of skillReferences(text, names))
      found.push({ name, from: at + 1 + start, to: at + 1 + end })
  })

  return found
}

type Descriptions = ReadonlyMap<string, string>

interface Offered {
  readonly commands: Descriptions
  readonly skills: Descriptions
}

const nothingOffered: Offered = { commands: new Map(), skills: new Map() }

const key = new PluginKey<Offered>("commandHighlight")

const ICON = "before:content-[''] before:mask-(--command-icon) before:mask-no-repeat"

const COMMAND = `font-medium text-command ${ICON} before:bg-current before:mr-[0.2em] before:inline-block before:size-[0.9em] before:align-[-0.1em] before:mask-contain before:mask-center`

const SKILL_SIGIL = `relative font-medium tracking-[0.5em] text-transparent caret-command selection:bg-[Highlight] selection:text-transparent ${ICON} before:absolute before:inset-0 before:bg-command before:mask-size-[0.9em] before:mask-left`

const SKILL_NAME = "font-medium text-command"

const mark = (from: number, to: number, className: string, title = "") =>
  Decoration.inline(from, to, { class: className, spellcheck: "false", title })

const highlighted = (doc: ProseMirrorNode, { commands, skills }: Offered) => {
  const leading = leadingCommand(doc, commands)

  return DecorationSet.create(doc, [
    ...(leading === null
      ? []
      : [mark(leading.from, leading.to, COMMAND, commands.get(leading.name))]),
    ...referencedSkills(doc, skills).flatMap(({ name, from, to }) => [
      mark(from, from + 1, SKILL_SIGIL, skills.get(name)),
      mark(from + 1, to, SKILL_NAME, skills.get(name)),
    ]),
  ])
}

export const CommandHighlight = Extension.create({
  name: "commandHighlight",

  addProseMirrorPlugins: () => [
    new Plugin({
      key,
      state: {
        init: (): Offered => nothingOffered,
        apply: (transaction, offered): Offered => transaction.getMeta(key) ?? offered,
      },
      props: {
        decorations: (state) => highlighted(state.doc, key.getState(state) ?? nothingOffered),
      },
    }),
  ],
})

type Sigil = "/" | "$"

interface Named {
  readonly name: string
  readonly description: string
}

const choice = (sigil: Sigil, { name, description }: Named): Choice => ({
  key: name,
  content: (
    <>
      <span className="shrink-0 font-mono">
        {sigil}
        {name}
      </span>
      <span className="truncate text-muted-foreground">{description}</span>
    </>
  ),
  insert: (target, range) =>
    target.chain().focus().insertContentAt(range, `${sigil}${name} `).run(),
})

const matching = (sigil: Sigil, offered: ReadonlyArray<Named>, typed: string) =>
  offered.flatMap((named) =>
    named.name.toLowerCase().includes(typed) ? [choice(sigil, named)] : [],
  )

const AMOUNT = /^\d[\d.,]*[kmbt]?$/

const descriptionsOf = (named: ReadonlyArray<Named>) =>
  new Map(named.map(({ name, description }) => [name, description]))

export function useCommandSources(
  editor: Editor,
  commands: ReadonlyArray<AgentCommand>,
): ReadonlyArray<PickerSource> {
  const skills = useMemo(
    () =>
      commands.flatMap(({ skill, description }) =>
        skill === undefined ? [] : [{ name: skill, description }],
      ),
    [commands],
  )

  useLayoutEffect(() => {
    const offered: Offered = {
      commands: descriptionsOf(commands),
      skills: descriptionsOf(skills),
    }

    editor.view.dispatch(editor.state.tr.setMeta(key, offered).setMeta("addToHistory", false))
  }, [editor, commands, skills])

  return [
    {
      trigger: { char: "/", pattern: /\S/u },
      label: "Commands",
      opensAt: (doc, start) => messageStart(doc)?.from === start,
      choices: (typed) => matching("/", commands, typed),
    },
    {
      trigger: { char: "/", pattern: /\S/u },
      label: "Skills",
      choices: (typed) => matching("$", skills, typed),
    },
    {
      trigger: { char: "$", pattern: /\S/u },
      label: "Skills",
      choices: (typed) => (AMOUNT.test(typed) ? [] : matching("$", skills, typed)),
    },
  ]
}
