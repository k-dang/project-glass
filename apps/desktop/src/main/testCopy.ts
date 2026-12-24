import { userInfo } from "node:os"
import { relative } from "node:path"

// WARNING: `homedir()` follows HOME and USERPROFILE, which the demos also point at their own GLASS_HOME.
export const isTestCopy = (glassHome: string | undefined) =>
  glassHome !== undefined && glassHome !== "" && relative(userInfo().homedir, glassHome) !== ""
