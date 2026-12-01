import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const FOLDER_PICK_PRELOAD = join(import.meta.dirname, "folder-pick.cjs")

export const folderPickerPid = (pickFile: string) =>
  existsSync(`${pickFile}.pid`) ? Number(readFileSync(`${pickFile}.pid`, "utf8")) : undefined

export const forgetFolderPicker = (pickFile: string) => rmSync(`${pickFile}.pid`, { force: true })

export const setFolderPick = (pickFile: string, folder: string | undefined, cancel: boolean) => {
  if (cancel === (folder !== undefined)) throw new Error("choose-folder takes a folder or --cancel")
  if (folder === undefined) {
    rmSync(pickFile, { force: true })
    return "The next folder pick is cancelled"
  }
  const path = resolve(folder)
  if (!existsSync(path)) throw new Error(`${path} does not exist`)
  if (!statSync(path).isDirectory()) throw new Error(`${path} is not a folder`)
  writeFileSync(pickFile, path)
  return `The next folder pick answers ${path}`
}
