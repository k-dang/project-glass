export const PI_QUESTION_TOOL = "glass_ask_user"

const questionDescription =
  "Ask the user one question and wait for their answer. Give options when the answer is one of a few choices; leave them out for the user to answer in their own words."

export const piQuestionExtension = `
export default function (pi) {
  pi.registerTool({
    name: ${JSON.stringify(PI_QUESTION_TOOL)},
    label: "Ask the user",
    description: ${JSON.stringify(questionDescription)},
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question, as the user should read it." },
        options: {
          type: "array",
          items: { type: "string" },
          description: "The answers the user can choose from, if any.",
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
    async execute(_toolCallId, { question, options }, signal, _onUpdate, ctx) {
      const answer =
        Array.isArray(options) && options.length > 0
          ? await ctx.ui.select(question, options, { signal })
          : await ctx.ui.input(question, undefined, { signal })
      if (answer === undefined) throw new Error("The user didn't answer.")
      return { content: [{ type: "text", text: answer }], details: undefined }
    },
  })
}
`
