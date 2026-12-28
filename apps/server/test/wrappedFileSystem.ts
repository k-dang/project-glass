import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Effect, FileSystem, Layer, PlatformError } from "effect"

export const wrappedFileSystem = (
  wrap: (fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>,
) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem

      return FileSystem.FileSystem.of({ ...fs, ...wrap(fs) })
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer))

export const fileSystemFailure = (method: string, _tag: "NotFound" | "PermissionDenied") =>
  Effect.fail(PlatformError.systemError({ module: "FileSystem", method, _tag }))
