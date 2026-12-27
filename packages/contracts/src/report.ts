import { Schema } from "effect"

export const WRITE_REPORT_TOOL = "write_report"

const Prose = Schema.Trimmed.check(Schema.isNonEmpty())

const PicturePath = Schema.Trimmed.check(Schema.isNonEmpty()).annotate({
  description:
    "A PNG file you saved in .glass/, by its path from your Thread's folder, such as .glass/before.png: a screenshot you took with your own browser.",
})

const claimFields = {
  claim: Prose.annotate({ description: "What works, in one sentence of about 12 words." }),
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
  claim: Prose.annotate({ description: "What you did not check, in about 8 words." }),
  why: Prose.annotate({
    description: "Why it matters and why you did not check it, in one sentence of about 15 words.",
  }),
})

export type UncheckedClaim = typeof UncheckedClaim.Type

const reportFields = <Claim extends Schema.Top>(claim: Claim) => ({
  changed: Prose.annotate({
    description:
      "The headline: the main thing that is different now for whoever uses it, in one plain sentence of about 15 words. Don't chain more in with semicolons or asides, and leave out the PR's link.",
  }),
  details: Schema.optionalKey(
    Schema.Array(Prose).check(Schema.isMaxLength(3)).annotate({
      description:
        "Up to three other changes the user would notice, each in one sentence of about 12 words. Leave out edge cases, what stayed the same and how you got there. Omit it when the headline says enough.",
    }),
  ),
  missing: Schema.optionalKey(
    Prose.annotate({
      description:
        "What the task asked for that isn't done or still fails, in one short sentence. Omit it when nothing is missing. What you only didn't check goes in unchecked.",
    }),
  ),
  learning: Schema.optionalKey(
    Prose.annotate({
      description:
        "Only when a Lead started you: a learning for it, in one short sentence. The Lead gets it, and the user's view of the Report leaves it out. Usually there is none, so omit it.",
    }),
  ),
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
