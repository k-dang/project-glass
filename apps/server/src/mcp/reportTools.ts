import { ReportInput, WRITE_REPORT_TOOL } from "@glass/contracts"
import { Context, Effect, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { Reports } from "../Reports"
import { acting, callingThread, explained, GlassToolFailure } from "./glassTools"
import { forThreads } from "./toolAudience"

const WriteReport = Tool.make(WRITE_REPORT_TOOL, {
  description:
    "Writes your Thread's Report, replacing the last one. The user and your Lead read it instead of your transcript, to judge your work in about half a minute. Leave out how you worked, routine test, lint or type runs, and CI results, which Glass shows itself.",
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
          const threadId = yield* callingThread(notAThread)

          const { report, replaced } = yield* reports
            .write(threadId, input)
            .pipe(Effect.mapError(explained))

          const kept = `Glass keeps your Report, written at commit ${report.commit}.`

          return { message: replaced ? `${kept} It replaced your last Report.` : kept }
        }),
    })
  }),
)
