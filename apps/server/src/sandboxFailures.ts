import { Schema } from "effect"

export class MissingLogin extends Schema.TaggedError<MissingLogin>()("MissingLogin", {
  login: Schema.String,
  fix: Schema.String,
  message: Schema.String,
}) {}

export const missingLogin = (login: string, fix: string) =>
  new MissingLogin({ login, fix, message: `Missing login: ${login}. Run \`${fix}\`.` })

export const isMissingLogin = Schema.is(MissingLogin)

export class NoCapacity extends Schema.TaggedError<NoCapacity>()("NoCapacity", {
  message: Schema.String,
}) {}

export const noCapacity = (message: string) => new NoCapacity({ message })

export const isNoCapacity = Schema.is(NoCapacity)

export class SandboxGone extends Schema.TaggedError<SandboxGone>()("SandboxGone", {}) {}

export const isSandboxGone = Schema.is(SandboxGone)
