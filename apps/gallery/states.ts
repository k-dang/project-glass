import type { Locator, Page } from "@playwright/test"
import { REPLAYED_PREFIX } from "../server/test/galleryReplay.ts"
import { settledPage } from "./inPage.ts"

export interface State {
  readonly area: string
  readonly name: string
  readonly reach: (window: Page) => Promise<void | "nothing new">
  readonly focus?: (window: Page) => Locator
  readonly focusPadding?: number
  readonly wholeTranscript?: true
  readonly after?: (window: Page) => Promise<void>
}

const transcript = (window: Page) => window.getByRole("region", { name: "Transcript" })

const turns = (window: Page) =>
  transcript(window).locator('[data-slot="message-scroller-content"] > *')

export const area = async (window: Page, name: string) => {
  await window.keyboard.press("Escape")
  await window.locator("[data-ending-style]").first().waitFor({ state: "detached" })
  await window
    .getByRole("navigation", { name: "App areas" })
    .getByRole("link", { name, exact: true })
    .click()
}

export const reviewsList = async (window: Page, list: string, arrangement = "Recent") => {
  await area(window, "Reviews")
  const back = window.getByRole("button", { name: "Back to PRs" })

  if (await back.isVisible()) await back.click()
  await window.getByRole("tab", { name: list }).click()

  if (list === "Review queue") return

  await window
    .getByRole("group", { name: "Arrange PRs" })
    .getByRole("button", { name: arrangement })
    .click()
}

export const pullRequest = async (window: Page, title: string, list = "Needs review") => {
  await reviewsList(window, list)
  await window.getByRole("button", { name: new RegExp(`^${title}`) }).click()
  await window.getByRole("heading", { name: new RegExp(`^${title} #\\d+`) }).waitFor()
}

export const workspaceTab = async (window: Page, tab: string) => {
  await window
    .getByRole("tablist", { name: "PR workspace" })
    .getByRole("tab", { name: tab })
    .click()
}

export const newThread = async (window: Page) => {
  await area(window, "Threads")
  await window.getByRole("link", { name: "New Thread" }).click()
  await window.getByRole("heading", { name: "What should we work on?" }).waitFor()
}

export const toast = (window: Page) => window.locator('[data-slot="toast"]')

const fileTab = async (window: Page, tab: string | RegExp) => {
  await window.getByRole("tablist", { name: "File panel" }).getByRole("tab", { name: tab }).click()
}

export const threadsList = async (window: Page) => {
  await area(window, "Threads")

  const list = window.getByRole("navigation", { name: "Threads list" })
  await list.getByRole("link").first().waitFor()

  const foldedWorking = list.getByRole("button", { name: /^Working/, expanded: false })

  if ((await foldedWorking.count()) > 0) await foldedWorking.click()

  return list
}

const demoRows = (list: Locator) => list.getByRole("link").filter({ hasNotText: REPLAYED_PREFIX })

const listRow = (
  name: string,
  row: (list: Locator) => Locator,
  setUp?: (window: Page) => Promise<void>,
): State => {
  const found = (window: Page) =>
    row(window.getByRole("navigation", { name: "Threads list" })).first()

  return {
    area: "Threads list",
    name,
    focus: found,
    focusPadding: 0,
    reach: async (window) => {
      await (setUp ?? threadsList)(window)
      await found(window).scrollIntoViewIfNeeded()
    },
  }
}

const finishedRows = (list: Locator) =>
  list.getByRole("link", { description: /Finished/ }).filter({ hasNotText: REPLAYED_PREFIX })

const workingThread = "Inspect the repository layout"

const finishedThread = "Look around the repository"

const threadLink = (list: Locator, name: string) => list.getByRole("link", { name, exact: true })

async function* threadPages(window: Page) {
  const list = await threadsList(window)
  const viewport = list.locator("..")

  await viewport.evaluate((pane) => pane.scrollTo(0, 0))

  for (;;) {
    await window.evaluate(settledPage)
    yield list

    const moved = await viewport.evaluate((pane) => {
      const top = pane.scrollTop
      pane.scrollTop += pane.clientHeight

      return pane.scrollTop > top
    })

    if (!moved) break
  }

  await viewport.evaluate((pane) => pane.scrollTo(0, 0))
}

const thread = async (window: Page, name: string) => {
  for await (const list of threadPages(window)) {
    const link = threadLink(list, name)

    if ((await link.count()) === 0) continue

    await link.click()
    await link.and(list.locator('[aria-current="page"]')).waitFor()
    await transcript(window).waitFor()

    return
  }

  throw new Error(`No Thread named "${name}" in the sidebar`)
}

export const threadMenu = async (window: Page) => {
  await thread(window, finishedThread)
  const list = window.getByRole("navigation", { name: "Threads list" })
  await threadLink(list, finishedThread).click({ button: "right" })
  await window.getByRole("menu", { name: "Thread actions" }).waitFor()
}

const panePicker = (window: Page) => window.getByRole("tabpanel", { name: "New tab" })

export const openPanePicker = async (window: Page) => {
  await thread(window, finishedThread)
  await window.keyboard.press("ControlOrMeta+D")
  await panePicker(window).waitFor()
}

export const closePanePicker = async (window: Page) => {
  await window.keyboard.press("ControlOrMeta+D")
  await panePicker(window).waitFor({ state: "detached" })
}

export const paneDivider = (window: Page) =>
  window.getByRole("separator", { name: "Resize the Side panel" })

export const focusPaneDivider = async (window: Page) => {
  for (const _ of ["New tab", "Close New tab", "tab", "divider"])
    await window.keyboard.press("Shift+Tab")

  await paneDivider(window).and(window.locator(":focus-visible")).waitFor()
}

const dialog = (name?: string | RegExp) => (window: Page) =>
  window.getByRole("dialog", name === undefined ? {} : { name })

const openCopyMenu = async (window: Page) => {
  await pullRequest(window, "Fix the typo in the README")
  await window.keyboard.press("c")
  await dialog("Copy")(window).and(window.locator(":focus")).waitFor()
}

export const copyPullRequestLink = async (window: Page) => {
  await openCopyMenu(window)
  await window.keyboard.press("g")
  await toast(window).waitFor()
}

export const settingsSection = async (window: Page, section: string) => {
  await area(window, "Settings")
  await window
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: section })
    .click()
  await visible(window, "region", section)
}

export const displaySettings = (window: Page) =>
  window.getByRole("dialog").filter({ hasText: "Word wrap" })

const visible = (window: Page, role: Parameters<Page["getByRole"]>[0], name: string | RegExp) =>
  window.getByRole(role, { name }).first().waitFor()

const composer = (window: Page) => window.getByRole("textbox", { name: "Message" })

const composerPicker = (name: string) => (window: Page) =>
  window.getByRole("listbox", { name }).or(composer(window))

export const typeInNewThread = async (window: Page, typed: string, picker: string, delay = 0) => {
  await newThread(window)
  await composer(window).click()
  await window.keyboard.type(typed, { delay })
  await window.getByRole("listbox", { name: picker }).getByRole("option").first().waitFor()
}

export const clearComposer = async (window: Page) => {
  await window.keyboard.press("Escape")
  await window.keyboard.press("ControlOrMeta+A")
  await window.keyboard.press("Delete")
}

export const states: ReadonlyArray<State> = [
  {
    area: "Dashboard",
    name: "Dashboard",
    reach: async (window) => {
      await area(window, "Dashboard")
      await visible(window, "list", "Open to-dos")
      await visible(window, "list", "Activity totals")
    },
  },
  {
    area: "Inbox",
    name: "Question from an outside agent",
    focus: (window) =>
      window
        .getByRole("heading", { name: "Ship the retry change?" })
        .or(window.locator("form").filter({ has: window.getByRole("radiogroup") })),
    reach: async (window) => {
      await area(window, "Inbox")
      await window.getByRole("option", { name: /Ship the retry change/ }).click()
      await visible(window, "radiogroup", "Choices")
    },
  },
  {
    area: "Reviews",
    name: "Needs review",
    reach: async (window) => {
      await reviewsList(window, "Needs review")
      await visible(window, "button", /^Rate-limit the public API/)
    },
  },
  {
    area: "Reviews",
    name: "Needs review, by repository",
    reach: async (window) => {
      await reviewsList(window, "Needs review", "By repository")
      await visible(window, "button", /^Rate-limit the public API/)
    },
  },
  {
    area: "Reviews",
    name: "My PRs",
    reach: async (window) => {
      await reviewsList(window, "My PRs")
      await visible(window, "button", /^Retry failed webhook deliveries/)
    },
  },
  {
    area: "Reviews",
    name: "Reviewing",
    reach: async (window) => {
      await reviewsList(window, "Reviewing")
      await window.getByRole("tabpanel", { name: "Reviewing" }).waitFor()
    },
  },
  {
    area: "Reviews",
    name: "Review queue",
    reach: async (window) => {
      await reviewsList(window, "Review queue")
      await window.getByRole("tabpanel", { name: "Review queue" }).waitFor()
    },
  },
  {
    area: "PR workspace",
    name: "Overview with a Draft",
    focus: (window) =>
      window
        .locator("section")
        .filter({ has: window.getByRole("heading", { name: /^Your Drafts/ }) })
        .last(),
    reach: async (window) => {
      await pullRequest(window, "Fix the typo in the README")
      await workspaceTab(window, "Overview")
      await visible(window, "heading", /^Your Drafts/)
    },
  },
  {
    area: "PR workspace",
    name: "Changes with a Draft",
    reach: async (window) => {
      await pullRequest(window, "Fix the typo in the README")
      await workspaceTab(window, "Changes")
      await visible(window, "textbox", "Draft on README.md line +1")
    },
  },
  {
    area: "PR workspace",
    name: "Finish your Review",
    focus: dialog("Finish your Review"),
    reach: async (window) => {
      await pullRequest(window, "Fix the typo in the README")
      await window.getByRole("button", { name: /^Finish Review/ }).click()
      await visible(window, "dialog", "Finish your Review")
    },
  },
  {
    area: "PR workspace",
    name: "Agent review and Review threads",
    reach: async (window) => {
      await pullRequest(window, "Rate-limit the public API")
      await workspaceTab(window, "Overview")
      await window.getByText("Can we ship this behind the flag first").first().waitFor()
      await window.getByText("Any caller can mint a fresh bucket").first().waitFor()
    },
  },
  {
    area: "PR workspace",
    name: "Changes across several files",
    reach: async (window) => {
      await pullRequest(window, "Rate-limit the public API")
      await workspaceTab(window, "Changes")
      await visible(window, "treeitem", /middleware/)
    },
  },
  {
    area: "PR workspace",
    name: "Notes",
    reach: async (window) => {
      await pullRequest(window, "Rate-limit the public API")
      await workspaceTab(window, "Changes")
      await fileTab(window, /^Notes/)
      await window.getByRole("tabpanel", { name: /^Notes/ }).waitFor()
    },
  },
  {
    area: "PR workspace",
    name: "Repository",
    reach: async (window) => {
      await pullRequest(window, "Rate-limit the public API")
      await workspaceTab(window, "Repository")
      await window.getByRole("tabpanel", { name: "Repository" }).waitFor()
    },
  },
  {
    area: "PR workspace",
    name: "Failing checks and requested changes",
    reach: async (window) => {
      await pullRequest(window, "Retry failed webhook deliveries", "My PRs")
      await workspaceTab(window, "Overview")
      await window.getByText("Back off between attempts").first().waitFor()
    },
  },
  {
    area: "Tours",
    name: "Write a Tour",
    reach: async (window) => {
      await pullRequest(window, "Tour example: validate before saving")
      await fileTab(window, "Tour")
      await visible(window, "button", "Write Tour")
    },
  },
  {
    area: "Tours",
    name: "Saved Tour",
    focus: (window) => window.getByRole("region", { name: "Saved Tour" }),
    reach: async (window) => {
      await window.getByRole("button", { name: "Write Tour" }).click()
      await visible(window, "region", "Saved Tour")
    },
  },
  {
    area: "Tours",
    name: "Reading a Tour",
    reach: async (window) => {
      await window
        .getByRole("region", { name: "Notifications" })
        .getByRole("button", { name: "Start reading" })
        .click()
      await toast(window).waitFor({ state: "detached" })
    },
  },
  {
    area: "To-dos",
    name: "To-dos",
    reach: async (window) => {
      await area(window, "To-dos")
      await visible(window, "list", "Open to-dos")
    },
  },
  {
    area: "Threads",
    name: "New Thread",
    reach: newThread,
  },
  {
    area: "Threads list",
    name: "Whole list",
    focus: (window) => demoRows(window.getByRole("navigation", { name: "Threads list" })),
    reach: async (window) => {
      const list = await threadsList(window)

      for (const marker of [/Working/, /Waiting on you/, /Failed/, /PR open/])
        await list.getByRole("link", { description: marker }).first().waitFor()

      await demoRows(list).last().scrollIntoViewIfNeeded()
    },
  },
  listRow("Finished", finishedRows),
  listRow("Working", (list) => list.getByRole("link", { description: /Working/ })),
  listRow("Waiting on you", (list) => list.getByRole("link", { description: /Waiting on you/ })),
  listRow("Failed", (list) =>
    list.getByRole("link", { description: /Failed/ }).filter({ hasNotText: REPLAYED_PREFIX }),
  ),
  listRow("Linked to a PR", (list) => list.getByRole("link", { description: /PR open/ })),
  {
    area: "Threads",
    name: "Remove Settled Threads",
    focus: (window) => window.getByRole("alertdialog", { name: /^Remove / }),
    reach: async (window) => {
      const list = await threadsList(window)
      await list.getByRole("button", { name: "Remove Settled Threads" }).click()
      await window.getByRole("alertdialog", { name: /^Remove / }).waitFor()
    },
  },
  listRow(
    "Open",
    (list) => list.locator('a[aria-current="page"]'),
    async (window) => {
      await thread(window, workingThread)
      await window.mouse.move(0, 0)
    },
  ),
  listRow(
    "Seen",
    (list) => threadLink(list, finishedThread),
    async (window) => {
      await thread(window, finishedThread)
      await window
        .getByRole("link", { name: finishedThread, exact: true, description: /Finished/ })
        .waitFor({ state: "detached" })
      await thread(window, workingThread)
    },
  ),
  {
    area: "Threads",
    name: "Finished",
    focus: turns,
    reach: (window) => thread(window, finishedThread),
  },
  {
    area: "Threads",
    name: "Waiting on a Permission request",
    focus: turns,
    reach: async (window) => {
      const waiting = (await threadsList(window))
        .getByRole("link", { description: /Waiting on you/ })
        .filter({ hasNotText: REPLAYED_PREFIX })

      for (const link of await waiting.all()) {
        await link.click()
        const allow = window.getByRole("button", { name: "Allow", exact: true })
        const question = window.getByRole("radiogroup")
        await allow.or(question).first().waitFor()

        if (await allow.isVisible()) return
      }

      throw new Error("No Thread is waiting on a Permission request")
    },
  },
  {
    area: "Threads",
    name: "Failed",
    focus: turns,
    reach: (window) => thread(window, "Check for outdated dependencies"),
  },
  {
    area: "Threads",
    name: "Pane divider focused",
    reach: async (window) => {
      await openPanePicker(window)
      await focusPaneDivider(window)
    },
    after: closePanePicker,
  },
  {
    area: "Activity",
    name: "Activity",
    reach: async (window) => {
      await area(window, "Activity")
      await visible(window, "region", "Today")
    },
  },
  ...[
    "Repositories",
    "Agent harnesses",
    "Tours",
    "Agent reviews",
    "Schedules",
    "Outside agents",
    "Appearance",
    "Storage",
  ].map((section): State => ({
    area: "Settings",
    name: section,
    reach: (window) => settingsSection(window, section),
  })),
  {
    area: "Overlays",
    name: "Keyboard shortcuts",
    focus: dialog(),
    reach: async (window) => {
      await area(window, "Dashboard")
      await window.getByRole("button", { name: "Command menu" }).click()
      await window
        .getByRole("option", { name: /^Keyboard shortcuts/ })
        .first()
        .click()
      await visible(window, "textbox", "Search keyboard shortcuts")
    },
  },
  {
    area: "Overlays",
    name: "Global chat",
    focus: dialog(/Global chat/),
    reach: async (window) => {
      await area(window, "Dashboard")
      await window.getByRole("button", { name: "Global chat" }).click()
      await visible(window, "dialog", /Global chat/)
    },
  },
  {
    area: "Overlays",
    name: "Command menu",
    focus: dialog(),
    reach: async (window) => {
      await area(window, "Dashboard")
      await window.keyboard.press("ControlOrMeta+K")
      await visible(window, "dialog", /./)
    },
  },
  {
    area: "Overlays",
    name: "Copy menu",
    focus: dialog("Copy"),
    reach: openCopyMenu,
  },
  {
    area: "Popups",
    name: "Toast",
    focus: toast,
    reach: async (window) => {
      await copyPullRequestLink(window)

      await toast(window).hover()
    },
    after: async (window) => {
      await window.mouse.move(0, 0)
      await toast(window).waitFor({ state: "detached" })
    },
  },
  {
    area: "Popups",
    name: "Tooltip",
    focus: (window) =>
      window.getByRole("link", { name: "Activity", exact: true }).or(window.getByRole("tooltip")),
    reach: async (window) => {
      await area(window, "Dashboard")
      await window
        .getByRole("navigation", { name: "App areas" })
        .getByRole("link", { name: "Activity", exact: true })
        .hover()
      await window.getByRole("tooltip").waitFor()
    },
  },
  {
    area: "Popups",
    name: "Thread actions",
    focus: (window) => window.getByRole("menu"),
    focusPadding: 48,
    reach: threadMenu,
  },
  {
    area: "Popups",
    name: "Display settings popover",
    focus: displaySettings,
    reach: async (window) => {
      await pullRequest(window, "Rate-limit the public API")
      await workspaceTab(window, "Changes")
      await window.getByRole("button", { name: "Display settings" }).click()
      await displaySettings(window).waitFor()
    },
  },
  {
    area: "Popups",
    name: "Where the Thread runs select",
    focus: (window) => window.getByRole("listbox"),
    focusPadding: 48,
    reach: async (window) => {
      await newThread(window)
      await window.getByRole("combobox", { name: "Where the Thread runs" }).click()
      await window.getByRole("option").first().waitFor()
    },
  },
  {
    area: "Popups",
    name: "Model picker",
    focus: (window) => window.getByRole("dialog"),
    focusPadding: 48,
    reach: async (window) => {
      await newThread(window)
      await window.getByRole("button", { name: /^(Claude Code|pi): / }).click()
      await window.getByLabel("Agent harness").waitFor()
    },
  },
  {
    area: "Popups",
    name: "Mentions picker",
    focus: composerPicker("Mentions"),
    focusPadding: 48,
    reach: (window) => typeInNewThread(window, "@", "Mentions"),
    after: clearComposer,
  },
  {
    area: "Popups",
    name: "Commands picker",
    focus: composerPicker("Commands"),
    focusPadding: 48,
    reach: (window) => typeInNewThread(window, "/", "Commands"),
    after: clearComposer,
  },
]

const replayGroups = {
  "claude-code": "Claude Code replays",
  pi: "pi replays",
  codex: "Codex replays",
}

interface Replay {
  readonly harness: keyof typeof replayGroups
  readonly scenario: string
}

const openReplayed = async (window: Page, { harness, scenario }: Replay) => {
  await thread(window, `${REPLAYED_PREFIX}${harness}/${scenario}`)
  const openDetails = window.getByRole("button", { name: "Details", exact: true, pressed: true })

  if (await openDetails.isVisible()) await openDetails.click()
}

const expandAll = async (window: Page) => {
  const collapsed = transcript(window).locator('button[aria-expanded="false"]')

  if ((await collapsed.count()) === 0) return "nothing new"

  while ((await collapsed.count()) > 0)
    await collapsed.evaluateAll((buttons) => {
      for (const button of buttons) if ("click" in button) button.click()
    })

  return undefined
}

const replayOf = (label: string): ReadonlyArray<Replay> => {
  const [harness, scenario] = label.slice(REPLAYED_PREFIX.length).split("/")

  return (harness === "claude-code" || harness === "pi" || harness === "codex") &&
    scenario !== undefined
    ? [{ harness, scenario }]
    : []
}

export const replays = async (window: Page) => {
  const labels = new Set<string>()

  for await (const list of threadPages(window)) {
    const links = list.getByRole("link", { name: new RegExp(`^${REPLAYED_PREFIX}`) })

    for (const label of await links.evaluateAll((found) => found.map((link) => link.ariaLabel)))
      if (label !== null) labels.add(label)
  }

  if (labels.size === 0) throw new Error("No replayed Threads in the sidebar")

  return [...labels].flatMap(replayOf).toSorted((a, b) => a.scenario.localeCompare(b.scenario))
}

export const replayedStates = (found: ReadonlyArray<Replay>): ReadonlyArray<State> =>
  found.flatMap((replay) => [
    {
      area: replayGroups[replay.harness],
      name: replay.scenario,
      wholeTranscript: true,
      focus: turns,
      reach: (window: Page) => openReplayed(window, replay),
    },
    {
      area: replayGroups[replay.harness],
      name: `${replay.scenario}, expanded`,
      wholeTranscript: true,
      focus: turns,
      reach: async (window: Page) => {
        await openReplayed(window, replay)

        return expandAll(window)
      },
    },
  ])
