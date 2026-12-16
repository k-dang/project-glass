import { ReportInput, WRITE_REPORT_TOOL } from "@glass/contracts"
import { Context, Effect, Option, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { Reports } from "../Reports"
import { acting, explained, GlassToolFailure } from "./glassTools"
import { callingThreadId } from "./McpCredentials"
import { forThreads } from "./toolAudience"

const WriteReport = Tool.make(WRITE_REPORT_TOOL, {
  description:
    "Writes your Thread's Report, which the user and your Lead read in place of your transcript to judge your work. Keep it short enough to read in half a minute. Leave out how you worked, such as review or cleanup steps you ran or skipped. Don't list routine test, lint or type runs as claims; name a test only as how you checked a claim. Write one after work that changed files, and again after later changes; it replaces your last, and Glass marks it outdated once your branch moves past the commit it was written at. Attach before and after pictures by the paths of PNG files you saved in .glass/, which git ignores, such as screenshots you took in a browser; Glass keeps a copy with the Report. Never state CI results: Glass shows the PR's checks itself. The Report stays on this device and is never published.",
  parameters: ReportInput,
  success: Schema.Struct({ message: Schema.String }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreads)))

export const ReportTools = Toolkit.make(WriteReport)

const notAThread = new GlassToolFailure({ message: "Only a Thread's agent writes a Report." })

export const ReportToolHandlers = ReportTools.toLayer(
  Effect.gen(function* () {
    const reports = yield* Reports

    return ReportTools.of({
      write_report: (input) =>
        Effect.gen(function* () {
          const threadId = yield* callingThreadId.pipe(
            Effect.flatMap(
              Option.match({ onNone: () => Effect.fail(notAThread), onSome: Effect.succeed }),
            ),
          )

          const { report, replaced } = yield* reports
            .write(threadId, input)
            .pipe(Effect.mapError(explained))

          const kept = `Glass keeps your Report, written at commit ${report.commit}.`

          return { message: replaced ? `${kept} It replaced your last Report.` : kept }
        }),
    })
  }),
)
