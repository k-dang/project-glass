import { Schema, SchemaGetter } from "effect"

export type ApprovalPolicy = "untrusted" | "on-request" | "never"

export type ApprovalsReviewer = "user" | "auto_review"

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access"

export type SandboxPolicy =
  | { readonly type: "dangerFullAccess" }
  | { readonly type: "readOnly"; readonly networkAccess?: boolean }
  | {
      readonly type: "workspaceWrite"
      readonly writableRoots?: ReadonlyArray<string>
      readonly networkAccess?: boolean
    }

export type ReasoningSummary = "auto" | "concise" | "detailed" | "none"

export type UserInput =
  | { readonly type: "text"; readonly text: string; readonly text_elements: readonly [] }
  | { readonly type: "image"; readonly url: string }
  | { readonly type: "localImage"; readonly path: string }
  | { readonly type: "skill"; readonly name: string; readonly path: string }

export interface InitializeParams {
  readonly clientInfo: {
    readonly name: string
    readonly title: string | null
    readonly version: string
  }
  readonly capabilities: {
    readonly experimentalApi: boolean
    readonly requestAttestation: boolean
  } | null
}

export interface DynamicTool {
  readonly type: "function"
  readonly name: string
  readonly description: string
  readonly inputSchema: object
}

export const dynamicTool = (tool: {
  readonly name: string
  readonly description: string
  readonly parameters: object
}): DynamicTool => ({
  type: "function",
  name: tool.name,
  description: tool.description,
  inputSchema: tool.parameters,
})

export interface ThreadSettings {
  readonly model?: string
  readonly cwd?: string
  readonly approvalPolicy?: ApprovalPolicy
  readonly approvalsReviewer?: ApprovalsReviewer
  readonly sandbox?: SandboxMode
  readonly config?: { readonly [key: string]: Schema.Json }
  readonly baseInstructions?: string
  readonly developerInstructions?: string
}

export interface ThreadStartParams extends ThreadSettings {
  readonly ephemeral?: boolean
  readonly dynamicTools?: ReadonlyArray<DynamicTool>
  readonly environments?: readonly []
}

export interface ThreadResumeParams extends ThreadSettings {
  readonly threadId: string
  readonly excludeTurns?: boolean
}

export interface TurnStartParams {
  readonly threadId: string
  readonly input: ReadonlyArray<UserInput>
  readonly clientUserMessageId?: string
  readonly cwd?: string
  readonly approvalPolicy?: ApprovalPolicy
  readonly approvalsReviewer?: ApprovalsReviewer
  readonly sandboxPolicy?: SandboxPolicy
  readonly model?: string | null
  readonly effort?: string | null
  readonly summary?: ReasoningSummary
}

export interface RequestParams {
  readonly initialize: InitializeParams
  readonly "account/read": { readonly refreshToken?: boolean }
  readonly "config/read": { readonly cwd?: string }
  readonly "model/list": {
    readonly cursor?: string
    readonly limit?: number
    readonly includeHidden?: boolean
  }
  readonly "skills/list": { readonly cwds?: ReadonlyArray<string>; readonly forceReload?: boolean }
  readonly "skills/extraRoots/set": { readonly extraRoots: ReadonlyArray<string> }
  readonly "thread/start": ThreadStartParams
  readonly "thread/resume": ThreadResumeParams
  readonly "thread/unarchive": { readonly threadId: string }
  readonly "thread/fork": ThreadResumeParams & { readonly lastTurnId?: string }
  readonly "thread/turns/list": { readonly threadId: string; readonly limit?: number }
  readonly "thread/inject_items": {
    readonly threadId: string
    readonly items: ReadonlyArray<Schema.Json>
  }
  readonly "turn/start": TurnStartParams
  readonly "turn/steer": {
    readonly threadId: string
    readonly expectedTurnId: string
    readonly input: ReadonlyArray<UserInput>
    readonly clientUserMessageId: string
  }
  readonly "turn/interrupt": { readonly threadId: string; readonly turnId: string }
}

export type RequestMethod = keyof RequestParams

const TurnError = Schema.Struct({ message: Schema.String })

export const Turn = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  error: Schema.optional(Schema.NullOr(TurnError)),
})

export type Turn = typeof Turn.Type

const ThreadOpened = Schema.Struct({
  thread: Schema.Struct({ id: Schema.Trimmed.check(Schema.isNonEmpty()) }),
})

const Model = Schema.Struct({
  model: Schema.String,
  displayName: Schema.String,
  hidden: Schema.Boolean,
  isDefault: Schema.Boolean,
  supportedReasoningEfforts: Schema.Array(Schema.Struct({ reasoningEffort: Schema.String })),
  defaultReasoningEffort: Schema.String,
})

export type Model = typeof Model.Type

const Skill = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  path: Schema.String,
  enabled: Schema.Boolean,
})

export const requestResults = {
  initialize: Schema.Struct({ codexHome: Schema.String, userAgent: Schema.String }),
  "account/read": Schema.Struct({
    account: Schema.Unknown,
    requiresOpenaiAuth: Schema.Boolean,
  }),
  "config/read": Schema.Struct({
    config: Schema.Struct({
      model: Schema.optional(Schema.NullOr(Schema.String)),
      model_reasoning_effort: Schema.optional(Schema.NullOr(Schema.String)),
      mcp_servers: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
    }),
  }),
  "model/list": Schema.Struct({
    data: Schema.Array(Model),
    nextCursor: Schema.NullOr(Schema.String),
  }),
  "skills/list": Schema.Struct({
    data: Schema.Array(Schema.Struct({ skills: Schema.Array(Skill) })),
  }),
  "skills/extraRoots/set": Schema.Struct({}),
  "thread/start": ThreadOpened,
  "thread/resume": ThreadOpened,
  "thread/unarchive": ThreadOpened,
  "thread/fork": ThreadOpened,
  "thread/turns/list": Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  "thread/inject_items": Schema.Struct({}),
  "turn/start": Schema.Struct({ turn: Turn }),
  "turn/steer": Schema.Struct({ turnId: Schema.String }),
  "turn/interrupt": Schema.Struct({}),
} satisfies { readonly [M in RequestMethod]: Schema.Top }

export type RequestResult<M extends RequestMethod> = (typeof requestResults)[M]["Type"]

const ToolText = Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })

const AsyncQuestion = Schema.Struct({
  title: Schema.String,
  options: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
})

export type AsyncQuestion = typeof AsyncQuestion.Type

const KnownItem = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("userMessage"),
    id: Schema.String,
    clientId: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    type: Schema.Literal("agentMessage"),
    id: Schema.String,
    text: Schema.String,
    delivery: Schema.optional(Schema.NullOr(Schema.String)),
    questions: Schema.optional(Schema.NullOr(Schema.Array(AsyncQuestion))),
  }),
  Schema.Struct({
    type: Schema.Literal("reasoning"),
    id: Schema.String,
    summary: Schema.Array(Schema.String),
    content: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("commandExecution"),
    id: Schema.String,
    command: Schema.String,
    cwd: Schema.String,
    status: Schema.String,
    aggregatedOutput: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("fileChange"),
    id: Schema.String,
    status: Schema.String,
    changes: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        kind: Schema.Struct({ type: Schema.String }),
        diff: Schema.String,
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("mcpToolCall"),
    id: Schema.String,
    server: Schema.String,
    tool: Schema.String,
    status: Schema.String,
    arguments: Schema.Json,
    result: Schema.NullOr(Schema.Json),
    error: Schema.NullOr(Schema.Struct({ message: Schema.String })),
  }),
  Schema.Struct({
    type: Schema.Literal("dynamicToolCall"),
    id: Schema.String,
    tool: Schema.String,
    status: Schema.String,
    arguments: Schema.Json,
    contentItems: Schema.optional(Schema.NullOr(Schema.Array(ToolText))),
  }),
  Schema.Struct({ type: Schema.Literal("webSearch"), id: Schema.String, query: Schema.String }),
])

const knownKinds = new Set<string>(KnownItem.members.map((member) => member.fields.type.literal))

const OtherItem = Schema.Struct({
  type: Schema.String.check(Schema.makeFilter((kind) => !knownKinds.has(kind))),
  id: Schema.String,
}).pipe(
  Schema.decodeTo(
    Schema.Struct({ type: Schema.Literal("other"), kind: Schema.String, id: Schema.String }),
    {
      decode: SchemaGetter.transform(({ type, id }) => ({
        type: "other" as const,
        kind: type,
        id,
      })),
      encode: SchemaGetter.transform(({ kind, id }) => ({ type: kind, id })),
    },
  ),
)

export const ThreadItem = Schema.Union([KnownItem, OtherItem])

export type ThreadItem = typeof ThreadItem.Type

const InThread = { threadId: Schema.String }

const ItemDelta = Schema.Struct({ ...InThread, itemId: Schema.String, delta: Schema.String })

const message = <const M extends string, S extends Schema.Top>(method: M, params: S) =>
  Schema.Struct({ method: Schema.Literal(method), params })

export const Notification = Schema.Union([
  message("turn/started", Schema.Struct({ ...InThread, turn: Turn })),
  message("turn/completed", Schema.Struct({ ...InThread, turn: Turn })),
  message("item/started", Schema.Struct({ ...InThread, item: ThreadItem })),
  message("item/completed", Schema.Struct({ ...InThread, item: ThreadItem })),
  message("item/agentMessage/delta", ItemDelta),
  message("item/reasoning/textDelta", ItemDelta),
  message("item/reasoning/summaryTextDelta", ItemDelta),
  message("error", Schema.Struct({ ...InThread, error: TurnError, willRetry: Schema.Boolean })),
])

export type Notification = typeof Notification.Type

const ApprovalAsked = { reason: Schema.optional(Schema.NullOr(Schema.String)) }

const FileSystemAccess = Schema.Struct({
  read: Schema.NullOr(Schema.Array(Schema.String)),
  write: Schema.NullOr(Schema.Array(Schema.String)),
  entries: Schema.optionalKey(Schema.Array(Schema.Json)),
})

const NetworkAccess = Schema.Struct({ enabled: Schema.NullOr(Schema.Boolean) })

export const ServerRequest = Schema.Union([
  message(
    "item/commandExecution/requestApproval",
    Schema.Struct({
      ...ApprovalAsked,
      command: Schema.optional(Schema.NullOr(Schema.String)),
      cwd: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  message(
    "item/fileChange/requestApproval",
    Schema.Struct({ ...ApprovalAsked, grantRoot: Schema.optional(Schema.NullOr(Schema.String)) }),
  ),
  message(
    "item/permissions/requestApproval",
    Schema.Struct({
      ...ApprovalAsked,
      permissions: Schema.Struct({
        network: Schema.NullOr(NetworkAccess),
        fileSystem: Schema.NullOr(FileSystemAccess),
      }),
    }),
  ),
  message(
    "item/tool/requestUserInput",
    Schema.Struct({
      questions: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          header: Schema.String,
          question: Schema.String,
          isOther: Schema.Boolean,
          options: Schema.NullOr(
            Schema.Array(Schema.Struct({ label: Schema.String, description: Schema.String })),
          ),
        }),
      ),
    }),
  ),
  message("item/tool/call", Schema.Struct({ tool: Schema.String, arguments: Schema.Json })),
])

export type ServerRequest = typeof ServerRequest.Type

export type ServerRequestMethod = ServerRequest["method"]

export type ServerRequestParams<M extends ServerRequestMethod> = Extract<
  ServerRequest,
  { readonly method: M }
>["params"]

type ApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel"

export interface ServerRequestResults {
  readonly "item/commandExecution/requestApproval": { readonly decision: ApprovalDecision }
  readonly "item/fileChange/requestApproval": { readonly decision: ApprovalDecision }
  readonly "item/permissions/requestApproval": {
    readonly permissions: {
      readonly network?: typeof NetworkAccess.Type | null
      readonly fileSystem?: typeof FileSystemAccess.Type | null
    }
    readonly scope: "turn" | "session"
  }
  readonly "item/tool/requestUserInput": {
    readonly answers: { readonly [questionId: string]: { readonly answers: ReadonlyArray<string> } }
  }
  readonly "item/tool/call": {
    readonly contentItems: ReadonlyArray<{ readonly type: "inputText"; readonly text: string }>
    readonly success: boolean
  }
}
