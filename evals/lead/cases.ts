import { checks } from "./cases/checks.ts"
import { delegates } from "./cases/delegates.ts"
import { guards } from "./cases/guards.ts"
import { quiet } from "./cases/quiet.ts"
import { steers } from "./cases/steers.ts"
import type { Case } from "./model.ts"

const areas: ReadonlyArray<readonly [area: string, cases: ReadonlyArray<Case>]> = [
  ["delegates", delegates],
  ["checks", checks],
  ["guards", guards],
  ["quiet", quiet],
  ["steers", steers],
]

export const cases = areas.flatMap(([area, found]) => found.map((one) => ({ ...one, area })))
