import { readFileSync } from "node:fs"
import { Theme } from "@glass/contracts"
import { expect, it } from "vite-plus/test"

const styles = readFileSync(new URL("styles.css", import.meta.url), "utf8")

const colors = (theme: Theme, token: string) => {
  const block = styles.split(`\n[data-theme="${theme}"] {`)[1]?.split("\n}")[0]
  const [, light, dark] = block?.match(`--${token}: light-dark\\((.+), (.+)\\);`) ?? []

  return { light, dark }
}

it.each(Theme.literals)("shows the highlighted row of a popover in the %s theme", (theme) => {
  const accent = colors(theme, "accent")
  const popover = colors(theme, "popover")

  expect(accent).toEqual({ light: expect.any(String), dark: expect.any(String) })
  expect(popover).toEqual({ light: expect.any(String), dark: expect.any(String) })
  expect(accent.light).not.toBe(popover.light)
  expect(accent.dark).not.toBe(popover.dark)
})
