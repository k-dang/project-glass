import { opensInDefaultApp } from "@glass/contracts/desktop"
import { expect, it } from "@effect/vitest"

const canRunCode =
  "exe com scr bat cmd ps1 vbs js wsf hta msi lnk url reg jar sh command app desktop html svg doc xls ppt docm xlsm pptm"

it("opens no file that can run code when an agent names it", () => {
  const names = canRunCode.split(" ").map((extension) => `report.pdf.${extension}`)

  expect(names.filter(opensInDefaultApp)).toEqual([])
  expect(["demo.mp4", "report.PDF", "notes.docx"].every(opensInDefaultApp)).toBe(true)
})
