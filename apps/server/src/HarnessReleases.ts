import { type AgentHarness, harnessDefinitions, versionIn } from "@glass/contracts"
import { Context, Effect, Layer, Schema } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { warn } from "./diagnosticLog"

const codexRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ tag_name: Schema.String })),
)

const piRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
)

const releases: Record<
  AgentHarness,
  {
    readonly url: string
    readonly name: (body: string) => Effect.Effect<string, Schema.SchemaError>
  }
> = {
  "claude-code": {
    url: "https://downloads.claude.ai/claude-code-releases/latest",
    name: Effect.succeed,
  },
  pi: {
    url: "https://pi.dev/api/latest-version",
    name: (body) => Effect.map(piRelease(body), ({ version }) => version),
  },
  codex: {
    url: "https://releases.openai.com/codex/channels/latest",
    name: (body) => Effect.map(codexRelease(body), ({ tag_name }) => tag_name),
  },
}

export class HarnessReleases extends Context.Service<
  HarnessReleases,
  { readonly latest: (harness: AgentHarness) => Effect.Effect<string | null> }
>()("@glass/server/HarnessReleases") {
  static readonly layer = Layer.effect(
    HarnessReleases,
    Effect.gen(function* () {
      const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)

      return HarnessReleases.of({
        latest: (harness) =>
          http.get(releases[harness].url).pipe(
            Effect.flatMap((response) => response.text),
            Effect.flatMap(releases[harness].name),
            Effect.timeout("15 seconds"),
            Effect.map(versionIn),
            Effect.tapError((cause) =>
              warn(`Couldn't look up ${harnessDefinitions[harness].name}'s latest version`, cause),
            ),
            Effect.orElseSucceed(() => null),
          ),
      })
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer))
}
