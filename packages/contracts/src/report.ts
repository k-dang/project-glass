import { Schema } from "effect"

export const WRITE_REPORT_TOOL = "write_report"

const Prose = Schema.Trimmed.check(Schema.isNonEmpty())

const PicturePath = Schema.Trimmed.check(Schema.isNonEmpty()).annotate({
  description:
    "A PNG file you saved in .glass/, by its path from your Thread's folder, such as .glass/before.png: a screenshot you took with your own browser.",
})

const claimFields = {
  claim: Prose.annotate({ description: "What works, in one short sentence." }),
  how: Prose.annotate({
    description:
      "How you checked it, in a few words, such as the command you ran or what you did in the page.",
  }),
}

const CheckedClaimInput = Schema.Struct({
  ...claimFields,
  before: Schema.optionalKey(
    PicturePath.annotate({ description: "A picture from before the change, by its path." }),
  ),
  after: Schema.optionalKey(
    PicturePath.annotate({ description: "A picture from after the change, by its path." }),
  ),
})

export const PictureId = Schema.String.pipe(Schema.brand("PictureId"))

export type PictureId = typeof PictureId.Type

export const CheckedClaim = Schema.Struct({
  ...claimFields,
  before: Schema.optionalKey(PictureId),
  after: Schema.optionalKey(PictureId),
})

export type CheckedClaim = typeof CheckedClaim.Type

export const picturesOf = ({ before, after }: CheckedClaim) => [
  ...(before === undefined ? [] : [{ side: "before" as const, id: before }]),
  ...(after === undefined ? [] : [{ side: "after" as const, id: after }]),
]

export const UncheckedClaim = Schema.Struct({
  claim: Prose.annotate({ description: "What you did not check, in one short sentence." }),
  why: Prose.annotate({
    description: "Why it matters and why you did not check it, in one short sentence.",
  }),
})

export type UncheckedClaim = typeof UncheckedClaim.Type

const reportFields = <Claim extends Schema.Top>(claim: Claim) => ({
  changed: Prose.annotate({
    description:
      "What is different now for whoever uses it, and anything the task asked for that is missing or still failing, in one or two sentences, without the PR's link or how you got there. If a Lead started you, a learning for it may follow in one more sentence.",
  }),
  checked: Schema.Array(claim).annotate({
    description:
      "The few claims the user would want proven before accepting the work. Combine similar ones, such as the same behavior on several pages, into one.",
  }),
  unchecked: Schema.Array(UncheckedClaim).annotate({
    description:
      "Only the gaps the user might act on before accepting the work, including a check that matters but you couldn't run. Leave out what the task never asked for. Required: pass an empty list when there are none.",
  }),
})

export const ReportInput = Schema.Struct(reportFields(CheckedClaimInput))

export type ReportInput = typeof ReportInput.Type

export class Report extends Schema.Class<Report>("Report")({
  ...reportFields(CheckedClaim),
  commit: Schema.String,
  writtenAt: Schema.DateTimeUtcFromString,
}) {}

export const ReportWritten = Schema.TaggedStruct("Written", {
  report: Report,
  outdated: Schema.Boolean,
})

export const NoReport = Schema.TaggedStruct("NoReport", {})

export const ThreadReport = Schema.Union([ReportWritten, NoReport])

export type ThreadReport = typeof ThreadReport.Type
