import { assert, it } from "@effect/vitest"
import { AllowRequest, AnswerQuestion, answerRequest, DenyRequest } from "@glass/contracts"
import { Predicate } from "effect"
import { commandApproval, permissionsApproval, userInputQuestion } from "./codexRequests"

it("replies to Codex's approvals with the user's decision, cancelling one withdrawn unanswered", () => {
  const asked = commandApproval("request", {
    command: "touch notes.txt",
    cwd: "/work",
  })

  assert.deepInclude(asked.part, { toolName: "shell", inputSummary: "touch notes.txt" })
  assert.deepStrictEqual(
    [AllowRequest.make({}), DenyRequest.make({ reason: null })].map((answer) =>
      asked.reply(answerRequest(asked.part, answer) ?? null),
    ),
    [{ decision: "accept" }, { decision: "decline" }],
  )
  assert.deepStrictEqual(asked.reply(null), { decision: "cancel" })

  const network = { enabled: true }

  const permissions = permissionsApproval("request", {
    permissions: { network, fileSystem: null },
  })

  assert.deepStrictEqual(
    permissions.reply(answerRequest(permissions.part, AllowRequest.make({})) ?? null),
    {
      permissions: { network, fileSystem: null },
      scope: "turn",
    },
  )
  assert.deepStrictEqual(permissions.reply(null), { permissions: {}, scope: "turn" })
})

it("asks Codex's questions as one Question, answering each by its id with the choice or the text", () => {
  const asked = userInputQuestion("request", {
    questions: [
      {
        id: "tabs",
        header: "Style",
        question: "Tabs?",
        isOther: false,
        options: [
          { label: "Yes", description: "" },
          { label: "No", description: "" },
        ],
      },
      {
        id: "name",
        header: "",
        question: "Your name?",
        isOther: false,
        options: null,
      },
    ],
  })

  assert.deepStrictEqual(
    Predicate.isTagged(asked.part, "Question")
      ? asked.part.questions.map(({ header, freeText }) => [header, freeText])
      : [],
    [
      ["Style", false],
      [null, true],
    ],
  )

  const answered = answerRequest(
    asked.part,
    AnswerQuestion.make({
      answers: [
        { chosen: ["No"], text: null },
        { chosen: [], text: "Ada" },
      ],
    }),
  )

  assert.deepStrictEqual(asked.reply(answered ?? null), {
    answers: { tabs: { answers: ["No"] }, name: { answers: ["Ada"] } },
  })
  assert.deepStrictEqual(asked.reply(null), { answers: {} })
})
