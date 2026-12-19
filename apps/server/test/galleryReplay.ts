import { join } from "node:path"

export const REPLAYED_PREFIX = "replayed/"

export const serverTestDir = "apps/server/test"

export const sessionRecordings = (directory: string) => join(directory, "recordings", "sessions")

const testDir = process.env["GLASS_GALLERY_TEST_DIR"]

export const galleryReplay =
  testDir === undefined
    ? undefined
    : { recordings: sessionRecordings(testDir), transcripts: join(testDir, "transcripts") }
