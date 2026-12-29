import type { Page } from "@playwright/test"
import { settledPage } from "./inPage.ts"
import {
  area,
  closePanePicker,
  clearComposer,
  copyPullRequestLink,
  displaySettings,
  settingsSection,
  focusPaneDivider,
  newThread,
  openPanePicker,
  paneDivider,
  pullRequest,
  reviewsList,
  threadMenu,
  threadsList,
  typeInNewThread,
  workspaceTab,
} from "./states.ts"

export interface Interaction {
  readonly name: string
  readonly run: (window: Page) => Promise<void>
}

export const interactions: ReadonlyArray<Interaction> = [
  {
    name: "Command menu: open, search, choose",
    run: async (window) => {
      await area(window, "Dashboard")
      await window.keyboard.press("ControlOrMeta+K")
      await window.getByRole("dialog").waitFor()
      await window.keyboard.type("settings", { delay: 80 })
      await window.keyboard.press("ArrowDown")
      await window.keyboard.press("ArrowUp")
      await window.keyboard.press("Enter")
      await window.getByRole("dialog").waitFor({ state: "detached" })
    },
  },
  {
    name: "Select: pick where the Thread runs by keyboard, then by mouse",
    run: async (window) => {
      await newThread(window)
      const trigger = window.getByRole("combobox", { name: "Where the Thread runs" })
      await trigger.focus()
      await window.keyboard.press("Enter")
      await window.getByRole("listbox").waitFor()
      await window.keyboard.press("ArrowDown")
      await window.keyboard.press("Enter")
      await window.getByRole("listbox").waitFor({ state: "detached" })
      await trigger.click()
      await window.getByRole("option").first().click()
      await window.getByRole("listbox").waitFor({ state: "detached" })
    },
  },
  {
    name: "Popover: Model picker, type, Escape",
    run: async (window) => {
      await newThread(window)
      await window.getByRole("button", { name: /^(Claude Code|pi): / }).click()
      await window.getByLabel("Agent harness").waitFor()
      await window.keyboard.type("son", { delay: 80 })
      await window.keyboard.press("Escape")
      await window.getByLabel("Agent harness").waitFor({ state: "detached" })
    },
  },
  {
    name: "Menu: Thread actions by keyboard",
    run: async (window) => {
      await threadMenu(window)
      await window.keyboard.press("ArrowDown")
      await window.keyboard.press("Escape")
      await window.getByRole("menu").waitFor({ state: "detached" })
    },
  },
  {
    name: "Command menu: open Keyboard shortcuts from the rail",
    run: async (window) => {
      await area(window, "Dashboard")
      await window.getByRole("button", { name: "Command menu" }).click()
      await window
        .getByRole("combobox", { name: "Search actions, or paste a PR" })
        .fill("shortcuts")
      await window
        .getByRole("option", { name: /Keyboard shortcuts/ })
        .first()
        .waitFor()
      await window.keyboard.press("Enter")
      const shortcuts = window.getByRole("dialog", { name: "Keyboard shortcuts" })
      await shortcuts.waitFor()
      await window.keyboard.press("Escape")
      await shortcuts.waitFor({ state: "detached" })
    },
  },
  {
    name: "Button and input: type a repository to follow, then clear it",
    run: async (window) => {
      await area(window, "Settings")
      const input = window.getByRole("textbox", { name: "Follow a repository" })

      const follow = (disabled: boolean) =>
        window.getByRole("button", { name: "Follow", exact: true, disabled })

      await input.click()
      await window.keyboard.type("octo/demo", { delay: 80 })
      await follow(false).waitFor()
      await window.keyboard.press("Tab")
      await follow(false).hover()
      await input.click()
      await window.keyboard.press("ControlOrMeta+A")
      await window.keyboard.press("Backspace")
      await follow(true).waitFor()
    },
  },
  {
    name: "Tooltip: hover down the App areas",
    run: async (window) => {
      await area(window, "Dashboard")
      await window.mouse.move(640, 400)

      for (const link of await window
        .getByRole("navigation", { name: "App areas" })
        .getByRole("link")
        .all()) {
        await link.hover()
        await window
          .getByRole("tooltip", { name: (await link.getAttribute("aria-label")) ?? "" })
          .waitFor()
      }

      await window.mouse.move(640, 400)
    },
  },
  {
    name: "Collapsible: toggle the Settled Threads twice",
    run: async (window) => {
      const settled = (await threadsList(window)).getByRole("button", { name: /^Settled/ })

      for (const _ of [1, 2]) {
        const expanded = await settled.getAttribute("aria-expanded")
        await settled.click()
        await settled
          .and(window.locator(`[aria-expanded="${expanded === "true" ? "false" : "true"}"]`))
          .waitFor()
        await window.evaluate(settledPage)
      }
    },
  },
  {
    name: "Tabs: PR workspace by mouse, Changes toolbar popover",
    run: async (window) => {
      await pullRequest(window, "Rate-limit the public API")

      for (const tab of ["Changes", "Repository", "Overview", "Changes"]) {
        await workspaceTab(window, tab)
        await window.getByRole("tabpanel", { name: tab }).waitFor()
      }

      await window.getByRole("button", { name: "Display settings" }).click()
      await displaySettings(window).waitFor()
      await window.keyboard.press("Escape")
      await displaySettings(window).waitFor({ state: "detached" })
    },
  },
  {
    name: "Dialog and toast: Copy menu, then Finish your Review",
    run: async (window) => {
      await copyPullRequestLink(window)
      await window.getByRole("button", { name: /^Finish Review/ }).click()
      await window.getByRole("dialog", { name: "Finish your Review" }).waitFor()
      await window.keyboard.press("Escape")
      await window
        .getByRole("dialog", { name: "Finish your Review" })
        .waitFor({ state: "detached" })
    },
  },
  {
    name: "Alert dialog: Remove Settled Threads by keyboard, then cancel by mouse",
    run: async (window) => {
      await area(window, "Threads")

      const remove = window
        .getByRole("navigation", { name: "Threads list" })
        .getByRole("button", { name: "Remove Settled Threads" })

      const confirm = window.getByRole("alertdialog", { name: /^Remove / })
      await remove.click()
      await confirm.waitFor()
      await window.keyboard.press("Tab")
      await window.keyboard.press("Escape")
      await confirm.waitFor({ state: "detached" })
      await remove.click()
      await confirm.getByRole("button", { name: "Cancel" }).click()
      await confirm.waitFor({ state: "detached" })
    },
  },
  {
    name: "Tabs and toggle group: PR lists by keyboard",
    run: async (window) => {
      await reviewsList(window, "Needs review")
      await window.getByRole("tab", { name: "Needs review" }).focus()
      await window.keyboard.press("ArrowRight")
      await window.keyboard.press("Enter")
      await window.getByRole("tabpanel", { name: "My PRs" }).waitFor()
      await window.keyboard.press("ArrowLeft")
      await window.keyboard.press("Space")
      await window.getByRole("tabpanel", { name: "Needs review" }).waitFor()

      const arrange = window.getByRole("group", { name: "Arrange PRs" })
      await arrange.getByRole("button", { name: "Recent" }).focus()
      await window.keyboard.press("ArrowRight")
      await window.keyboard.press("Space")
      await arrange.getByRole("button", { name: "By repository", pressed: true }).waitFor()
      await window.keyboard.press("ArrowLeft")
      await window.keyboard.press("Enter")
      await arrange.getByRole("button", { name: "Recent", pressed: true }).waitFor()
    },
  },
  {
    name: "Switch: Show CPU and memory by keyboard, then by mouse",
    run: async (window) => {
      await settingsSection(window, "Appearance")
      const name = "Show CPU and memory"
      const setting = window.getByRole("switch", { name })
      const checked = (on: boolean) => window.getByRole("switch", { name, checked: on }).waitFor()
      const before = (await setting.getAttribute("aria-checked")) === "true"

      await setting.focus()
      await window.keyboard.press("Space")
      await checked(!before)
      await window.keyboard.press("Enter")
      await checked(before)
      await setting.click()
      await checked(!before)
      await setting.click()
      await checked(before)
    },
  },
  {
    name: "Side panel: resize by keyboard, then drag the divider",
    run: async (window) => {
      await openPanePicker(window)
      await focusPaneDivider(window)

      for (const key of ["ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowRight"])
        await window.keyboard.press(key, { delay: 120 })

      const box = await paneDivider(window).boundingBox()

      if (box === null) throw new Error("The pane divider has no box")

      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await window.mouse.move(x, y)
      await window.mouse.down()
      await window.mouse.move(x - 160, y, { steps: 20 })
      await window.mouse.move(x + 80, y, { steps: 20 })
      await window.mouse.up()
      await window.mouse.move(640, 400)
      await closePanePicker(window)
    },
  },
  {
    name: "Mentions picker: type @, filter, pick by keyboard, then Escape",
    run: async (window) => {
      const mentions = window.getByRole("listbox", { name: "Mentions" })
      await typeInNewThread(window, "@re", "Mentions", 80)
      await window.keyboard.press("ArrowDown")
      await window.keyboard.press("ArrowUp")
      await window.keyboard.press("Enter")
      await mentions.waitFor({ state: "detached" })
      await window.keyboard.type("and @", { delay: 80 })
      await mentions.waitFor()
      await window.keyboard.press("Escape")
      await mentions.waitFor({ state: "detached" })
      await clearComposer(window)
    },
  },
  {
    name: "Commands picker: type /, filter, pick by Tab, then by mouse",
    run: async (window) => {
      const commands = window.getByRole("listbox", { name: "Commands" })
      await typeInNewThread(window, "/de", "Commands", 80)
      await window.keyboard.press("ArrowDown")
      await window.keyboard.press("Tab")
      await commands.waitFor({ state: "detached" })
      await clearComposer(window)
      await window.keyboard.type("/", { delay: 80 })
      await commands.getByRole("option").nth(1).click()
      await commands.waitFor({ state: "detached" })
      await clearComposer(window)
    },
  },
]
