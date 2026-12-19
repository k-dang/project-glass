import { checks } from "./cases/checks.ts"
import { delegates } from "./cases/delegates.ts"
import { guards } from "./cases/guards.ts"
import { quiet } from "./cases/quiet.ts"
import { steers } from "./cases/steers.ts"
import type { Case } from "./model.ts"

export const cases: ReadonlyArray<Case> = [...delegates, ...checks, ...guards, ...quiet, ...steers]
