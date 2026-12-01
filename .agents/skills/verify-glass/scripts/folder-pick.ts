import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const FOLDER_PICK_PRELOAD = join(import.meta.dirname, "folder-pick.cjs")

export const folderPickerPid = (pickFile: string) => {
  try {
    return Number(readFileSync(`${pickFile}.pid`, "utf8"))
  } catch {
    return undefined
  }
}

export const setFolderPick = (pickFile: string, folder: string | undefined, cancel: boolean) => {
  if (cancel === (folder !== undefined)) throw new Error("choose-folder takes a folder or --cancel")
  if (folder === undefined) {
    rmSync(pickFile, { force: true })
    return "The next folder pick is cancelled"
  }
  const path = resolve(folder)
  const stats = statSync(path, { throwIfNoEntry: false })
  if (stats === undefined) throw new Error(`${path} does not exist`)
  if (!stats.isDirectory()) throw new Error(`${path} is not a folder`)
  writeFileSync(pickFile, path)
  return `The next folder pick answers ${path}`
}
