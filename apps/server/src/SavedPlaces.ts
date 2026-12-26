import { ResumableDestination, SavedPlaceError } from "@glass/contracts"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { warn } from "./diagnosticLog"

const encodeDestination = Schema.encodeEffect(Schema.fromJsonString(ResumableDestination))

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ destination: Schema.fromJsonString(ResumableDestination) })),
)

export class SavedPlaces extends Context.Service<
  SavedPlaces,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<ResumableDestination>, SavedPlaceError>
    readonly save: (destination: ResumableDestination) => Effect.Effect<void, SavedPlaceError>
  }
>()("@glass/server/SavedPlaces") {
  static readonly layer = Layer.effect(
    SavedPlaces,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient

      return SavedPlaces.of({
        list: Effect.fn("SavedPlaces.list")(
          function* () {
            const rows = yield* sql`SELECT destination FROM saved_place`

            return (yield* decodeRows(rows)).map(({ destination }) => destination)
          },
          Effect.tapError((cause) => warn("Couldn't read the saved place", cause)),
          Effect.mapError(
            () => new SavedPlaceError({ message: "Couldn't read your saved place. Try again." }),
          ),
        ),
        save: Effect.fn("SavedPlaces.save")(
          function* (destination: ResumableDestination) {
            const encoded = yield* encodeDestination(destination)

            yield* sql`
              INSERT INTO saved_place (area, destination)
              VALUES (${destination.area}, ${encoded})
              ON CONFLICT(area) DO UPDATE SET destination = excluded.destination
            `
          },
          Effect.tapError((cause) => warn("Couldn't save the place", cause)),
          Effect.mapError(
            () => new SavedPlaceError({ message: "Couldn't save your place. Try again." }),
          ),
        ),
      })
    }),
  )
}
