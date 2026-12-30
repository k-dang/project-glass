import { Schema } from "effect"

export const OneLine = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(200),
  Schema.isPattern(/^[^\n]*$/),
)

const Label = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(60),
  Schema.isPattern(/^[^\n]*$/),
)

const caption = OneLine.annotate({ description: "What the figure shows, in one line." })

const Diagram = Schema.Struct({
  mermaid: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(3_000)).annotate({
    description:
      "A small Mermaid diagram of one part of the decision, such as a flowchart of what happens. Keep it to a handful of short labels.",
  }),
  caption,
})

const VisualizationFigure = Schema.Struct({
  visualization: Schema.String.annotate({
    description:
      "The id show_visualization returned for a page the user should look at to decide, such as a mockup of the options.",
  }),
  caption,
})

export const DecisionFigure = Schema.Union([Diagram, VisualizationFigure])

export type DecisionFigure = typeof DecisionFigure.Type

export const DecisionLevel = Schema.Literals(["Low", "Medium", "High"])

export type DecisionLevel = typeof DecisionLevel.Type

export const DecisionTradeoff = Schema.Struct({
  quality: Label.check(Schema.isMaxLength(30)).annotate({
    description:
      'A quality the options differ in, worded so that High is always better, such as "Survives a restart".',
  }),
  level: DecisionLevel.annotate({ description: "How well the option does on it." }),
  because: Label.annotate({
    description: 'Why, in a few words, such as "a restart loses retries".',
  }),
})

export type DecisionTradeoff = typeof DecisionTradeoff.Type

export const DecisionOption = Schema.Struct({
  label: Label.annotate({
    description:
      'The option in a few words, such as "Retry from a queue". The user\'s answer names it.',
  }),
  why: Schema.optionalKey(OneLine).annotate({
    description:
      "What choosing it means, in one sentence. Omit when the label or the tradeoffs already say it.",
  }),
  recommended: Schema.optionalKey(Schema.Literal(true)).annotate({
    description: "Mark the option you recommend, one at most.",
  }),
  current: Schema.optionalKey(Schema.Literal(true)).annotate({
    description: "Mark the option that keeps things as they are today, if one does.",
  }),
  tradeoffs: Schema.optionalKey(
    Schema.Array(DecisionTradeoff).check(Schema.isMinLength(1), Schema.isMaxLength(4)).annotate({
      description:
        "How the option does on the qualities the options trade off, the same qualities in the same order on every option of the question. Glass lines them up in a table. Give them for the question that matters most, and omit them on all options of a small one.",
    }),
  ),
})

export type DecisionOption = typeof DecisionOption.Type

const qualitiesOf = (option: DecisionOption) =>
  (option.tradeoffs ?? []).map(({ quality }) => quality).join("\n")

const allDiffer = (names: ReadonlyArray<string>) =>
  new Set(names.map((name) => name.toLowerCase())).size === names.length

interface ConsistentlyAsked {
  readonly options?: ReadonlyArray<DecisionOption>
  readonly skippable?: true
}

const consistentOptions = Schema.makeFilter(({ options = [], skippable }: ConsistentlyAsked) => {
  const recommended = options.filter((option) => option.recommended).length

  if (recommended > 1) return "Mark at most one option of each question as recommended"

  if (skippable && recommended === 0)
    return "Recommend an option of each skippable question, since it becomes the default"

  if (options.filter((option) => option.current).length > 1)
    return "Mark at most one option of each question as current"

  if (!allDiffer(options.map(({ label }) => label)))
    return "Give each option of a question a different label"

  const [first] = options

  if (first !== undefined && options.some((option) => qualitiesOf(option) !== qualitiesOf(first)))
    return "Rate the same qualities in the same order on every option of a question, or none"

  return true
})

export const DecisionQuestion = Schema.Struct({
  ask: OneLine.annotate({
    description: 'The question, such as "What happens to a webhook that keeps failing?".',
  }),
  lean: Schema.optionalKey(OneLine).annotate({
    description:
      'What you recommend and why, in one sentence, such as "I\'d drop it after a day, because a late webhook helps nobody." Omit when you lean no way.',
  }),
  options: Schema.optionalKey(
    Schema.Array(DecisionOption).check(Schema.isMinLength(2), Schema.isMaxLength(4)),
  ).annotate({
    description:
      "Two to four options the user would seriously consider: each gains something the others don't and gives something up. Omit when only the user's own words can answer.",
  }),
  skippable: Schema.optionalKey(Schema.Literal(true)).annotate({
    description:
      "Mark a small question the user may leave unanswered. Your recommended option then goes in the answer as the default.",
  }),
}).check(consistentOptions)

export type DecisionQuestion = typeof DecisionQuestion.Type

const consistentQuestions = Schema.makeFilter(
  ({ questions }: { readonly questions: ReadonlyArray<DecisionQuestion> }) => {
    if (!allDiffer(questions.map(({ ask }) => ask))) return "Ask each question once"

    if (questions.every((question) => question.skippable))
      return "Leave at least one question the user must answer, not skippable"

    return true
  },
)

export const Decision = Schema.Struct({
  answer: Schema.optionalKey(OneLine).annotate({
    description:
      "What you recommend overall, in one sentence the user can act on without reading further. Omit when the questions say it all.",
  }),
  figures: Schema.optionalKey(
    Schema.Array(DecisionFigure).check(Schema.isMaxLength(3)).annotate({
      description: "Up to three diagrams or pages the user should look at to decide.",
    }),
  ),
  questions: Schema.Array(DecisionQuestion)
    .check(Schema.isMinLength(1), Schema.isMaxLength(4))
    .annotate({
      description:
        "What the user must decide, the most important first. The user answers them all together.",
    }),
  ownChoices: Schema.optionalKey(
    Schema.Array(OneLine).check(Schema.isMinLength(1), Schema.isMaxLength(6)).annotate({
      description:
        'Choices you made yourself that the user might reasonably overrule, one sentence each, such as "Retries keep the order the webhooks arrived in." Glass folds them under the questions. Leave out steps, files and anything with one sensible answer, and leave out ownChoices when nothing remains. Ask what the user must decide as a question instead.',
    }),
  ),
}).check(consistentQuestions)

export type Decision = typeof Decision.Type

const completePlan = Schema.makeFilter(({ answer, questions }: Decision) => {
  if (answer === undefined) return "Give the plan's answer: what you recommend, in one sentence"

  if (questions.some(({ lean }) => lean === undefined))
    return "Say in lean what you recommend on each question of a plan"

  if (questions.some(({ options = [] }) => !options.some(({ recommended }) => recommended)))
    return "Give each question of a plan options, and mark one as recommended"

  return true
})

export const Plan = Decision.check(completePlan)

export const decisionSummary = ({ answer, questions }: Decision) =>
  answer ?? questions[0]?.ask ?? ""

export const hasMoreToSee = ({
  decision,
  doc,
}: {
  readonly decision: Decision
  readonly doc?: string
}) => doc !== undefined || (decision.figures ?? []).length > 0

export const visualizationsIn = ({ figures = [] }: Decision) =>
  figures.flatMap((figure) => ("visualization" in figure ? [figure.visualization] : []))
