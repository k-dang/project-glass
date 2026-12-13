import { Schema } from "effect"

export const WRITE_REPORT_TOOL = "write_report"

const Prose = Schema.Trimmed.check(Schema.isNonEmpty())

const PicturePath = Schema.Trimmed.check(Schema.isNonEmpty()).annotate({
  description:
    "A PNG file you saved in .glass/, by its path from your Thread's folder, such as .glass/before.png: a screenshot you took with your own browser.",
})

const claimFields = {
  claim: Prose.annotate({ description: "What you claim works, in one sentence." }),
  how: Prose.annotate({
    description: "How you checked it, such as the command you ran or what you did in the page.",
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
  claim: Prose.annotate({ description: "What you did not check, in one sentence." }),
  why: Prose.annotate({ description: "Why you did not check it." }),
})

export type UncheckedClaim = typeof UncheckedClaim.Type

const reportFields = <Claim extends Schema.Top>(claim: Claim) => ({
  changed: Prose.annotate({ description: "What changed, as short prose." }),
  checked: Schema.Array(claim).annotate({
    description: "What you checked, each claim with how you checked it.",
  }),
  unchecked: Schema.Array(UncheckedClaim).annotate({
    description:
      "What you did not check, each with why. Required: pass an empty list only when you checked everything.",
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
