import { QuestionPart, type QuestionReply, type RequestPart } from "@glass/contracts"
import { Predicate, type Schema } from "effect"
import { permissionRequest, type ToolInput } from "../toolCalls"
import type {
  AsyncQuestion,
  ServerRequestMethod,
  ServerRequestParams,
  ServerRequestResults,
} from "./protocol"

export interface Asked<M extends ServerRequestMethod> {
  readonly part: RequestPart
  readonly reply: (settled: RequestPart | null) => ServerRequestResults[M]
}

const inputOf = (fields: Record<string, Schema.Json | null | undefined>): ToolInput =>
  Object.fromEntries(
    Object.entries(fields).flatMap(([name, value]) => (value == null ? [] : [[name, value]])),
  )

const allowed = (settled: RequestPart | null) =>
  Predicate.isTagged(settled, "PermissionRequest") && settled.status === "allowed"

const decision = (settled: RequestPart | null) =>
  settled === null ? "cancel" : allowed(settled) ? "accept" : "decline"

export const commandApproval = (
  requestId: string,
  params: ServerRequestParams<"item/commandExecution/requestApproval">,
): Asked<"item/commandExecution/requestApproval"> => ({
  part: permissionRequest(
    requestId,
    "shell",
    inputOf({ command: params.command, cwd: params.cwd, reason: params.reason }),
  ),
  reply: (settled) => ({ decision: decision(settled) }),
})

export const fileChangeApproval = (
  requestId: string,
  params: ServerRequestParams<"item/fileChange/requestApproval">,
): Asked<"item/fileChange/requestApproval"> => ({
  part: permissionRequest(
    requestId,
    "apply_patch",
    inputOf({ reason: params.reason, grantRoot: params.grantRoot }),
  ),
  reply: (settled) => ({ decision: decision(settled) }),
})

export const permissionsApproval = (
  requestId: string,
  params: ServerRequestParams<"item/permissions/requestApproval">,
): Asked<"item/permissions/requestApproval"> => {
  const { network, fileSystem } = params.permissions

  return {
    part: permissionRequest(
      requestId,
      "permissions",
      inputOf({ reason: params.reason, network, fileSystem }),
    ),
    reply: (settled) => ({
      permissions: allowed(settled) ? { network, fileSystem } : {},
      scope: "turn",
    }),
  }
}

export const asyncQuestion = (requestId: string, questions: ReadonlyArray<AsyncQuestion>) =>
  QuestionPart.make({
    requestId,
    questions: questions.map(({ title, options }) => ({
      header: null,
      question: title,
      detail: null,
      options: (options ?? []).map((label) => ({ label, description: null })),
      multiSelect: false,
      freeText: true,
    })),
    status: "waiting",
    answers: null,
    async: true,
  })

const replyAnswers = (reply: QuestionReply | undefined) =>
  reply === undefined ? [] : reply.text === null ? reply.chosen : [reply.text]

export const userInputQuestion = (
  requestId: string,
  params: ServerRequestParams<"item/tool/requestUserInput">,
): Asked<"item/tool/requestUserInput"> => ({
  part: QuestionPart.make({
    requestId,
    questions: params.questions.map(({ header, question, isOther, options }) => ({
      header: header === "" ? null : header,
      question,
      detail: null,
      options: (options ?? []).map(({ label, description }) => ({
        label,
        description: description === "" ? null : description,
      })),
      multiSelect: false,
      freeText: isOther || options === null || options.length === 0,
    })),
    status: "waiting",
    answers: null,
  }),
  reply: (settled) => {
    const answers = Predicate.isTagged(settled, "Question") ? (settled.answers ?? []) : null

    return {
      answers:
        answers === null
          ? {}
          : Object.fromEntries(
              params.questions.map(({ id }, index) => [
                id,
                { answers: replyAnswers(answers[index]) },
              ]),
            ),
    }
  },
})
