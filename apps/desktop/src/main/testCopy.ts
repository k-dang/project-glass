import { userInfo } from "node:os"
import { relative } from "node:path"

export const isTestCopy = (glassHome: string | undefined) =>
  glassHome !== undefined && glassHome !== "" && relative(userInfo().homedir, glassHome) !== ""
