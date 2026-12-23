export interface Fact {
  readonly id: string
  readonly fact: string
}

export interface Case {
  readonly id: string
  readonly number: number
  readonly size: "tiny" | "small" | "medium" | "large"
  readonly base: string
  readonly head: string
  readonly facts: ReadonlyArray<Fact>
  readonly mistake: string
}

export const OWNER = "k-dang"

export const REPO = "project-glass"

export const cases: ReadonlyArray<Case> = [
  {
    id: "stop-nightly-bench",
    number: 906,
    size: "tiny",
    base: "4015ddc45024af791da79ac30d97c744619638ae",
    head: "344c3396e776619472b95cc4d560f0990972a54f",
    facts: [
      { id: "no-nightly-run", fact: "The Bench workflow no longer runs by itself on a schedule." },
      {
        id: "other-triggers-stay",
        fact: "Bench still runs when someone dispatches it and on pull requests with the perf label.",
      },
    ],
    mistake: "Bench no longer runs on pull requests.",
  },
  {
    id: "lead-decides-result",
    number: 770,
    size: "tiny",
    base: "ffa28591af0019e6d45fa3ca873207a4c97fbb78",
    head: "baba0fa4662ee1e66ef2d29f5198be2bfbf59f55",
    facts: [
      {
        id: "result-can-differ",
        fact: "A Lead now decides what each Issue results in, which need not be a PR.",
      },
      {
        id: "changes-still-delegated",
        fact: "A Lead still hands every change to the repository to a Thread.",
      },
    ],
    mistake: "A Lead now makes small changes to the repository itself.",
  },
  {
    id: "remove-working-line",
    number: 768,
    size: "tiny",
    base: "90ce20b975076c1c04c7c235f5038f813033d0f9",
    head: "d3f1f78acfcd9f280d6c9b90958fa899d636a0e9",
    facts: [
      {
        id: "line-removed",
        fact: "The line naming a Lead's working Threads above its message box is gone.",
      },
      {
        id: "requests-stay",
        fact: "The card of requests that need the user still shows above the message box.",
      },
    ],
    mistake: "The Needs you card moves from the message box to the Threads panel.",
  },
  {
    id: "close-stuck-tooltips",
    number: 693,
    size: "tiny",
    base: "47af51b609e55d7bc22376c270f46b1403883770",
    head: "ce63068b3f33090892115336035b1a92dedd7169",
    facts: [
      {
        id: "stuck-over-title-bar",
        fact: "A tooltip stayed open when the pointer moved from its button onto the window's drag area.",
      },
      {
        id: "closes-on-leaving-page",
        fact: "A tooltip now closes when the pointer leaves its button for somewhere outside the page.",
      },
    ],
    mistake: "Only the New Thread button's tooltip changes; every other tooltip is left as it was.",
  },
  {
    id: "fold-finished-work",
    number: 720,
    size: "small",
    base: "8775957bd51fc1bfc8a44051777fe6de72712346",
    head: "a1e6a4b942bcb337b2b5224fa34989f8586b2314",
    facts: [
      {
        id: "work-folds",
        fact: "A finished Turn's work folds away, with its reply shown below the fold.",
      },
      {
        id: "only-done-turns",
        fact: "Only a Turn that ended well folds; one still running, failed or stopped keeps its old layout.",
      },
    ],
    mistake: "Failed and stopped Turns now fold their work too.",
  },
  {
    id: "delay-command-discovery",
    number: 852,
    size: "small",
    base: "4bcd7e229b85bd561b0acd81b53b6ea6a9ad5117",
    head: "2cc6c0679a4e60236e8a97643a86f1f4b91f7fca",
    facts: [
      {
        id: "waits-before-listing",
        fact: "Listing a Thread's Commands waits until the Thread has been in view for a moment, so Threads passed through quickly don't start it.",
      },
      { id: "slash-starts-it", fact: "A message that starts with / starts the listing at once." },
    ],
    mistake: "All Threads now share one cached list of Commands.",
  },
  {
    id: "cap-jump-matches",
    number: 884,
    size: "small",
    base: "fb4f5073e7cd574efe46af497f81288f59cac6cc",
    head: "8db315ff147a7ad395bead7e22f6cbe91fef5765",
    facts: [
      {
        id: "mounted-everything",
        fact: "Typing in the command menu used to put every PR and Thread on the page.",
      },
      {
        id: "best-matches-only",
        fact: "PR and Thread matches are ranked and limited to the best 20 of each before they are shown.",
      },
    ],
    mistake: "Actions and Recent entries in the menu are limited to 20 as well.",
  },
  {
    id: "merge-ask-leads-with-gaps",
    number: 584,
    size: "small",
    base: "8e17532b16654fb575c14d702167228844c5c90a",
    head: "9dfc105264ba68d48f0b988067d432c9f031758a",
    facts: [
      { id: "one-card", fact: "A merge ask shows the PR and its Thread's Report as one card." },
      {
        id: "unchecked-first",
        fact: "What the agent didn't check comes first, and what changed or was checked folds away.",
      },
      {
        id: "chip-replaces-bar",
        fact: "In the Thread view, a small chip that opens the Report replaces the full-width bar.",
      },
    ],
    mistake: "A Lead can no longer ask for a merge while anything is unchecked.",
  },
  {
    id: "findings-as-docs",
    number: 807,
    size: "medium",
    base: "973d77841e28e298f67255c863bf7870c59feea6",
    head: "2f161701a7919d9f3e494684784ea981bfe74572",
    facts: [
      {
        id: "docs-outlive-threads",
        fact: "Findings can be saved as a Doc, a file that stays after its Thread and Lead are gone.",
      },
      {
        id: "leads-and-their-threads",
        fact: "Only Leads and the Threads they started can use Docs.",
      },
      {
        id: "no-silent-overwrite",
        fact: "Saving a Doc under a name already in use is refused unless the agent says it is replacing it.",
      },
      {
        id: "tasks-say-what-to-deliver",
        fact: "Leads are now told to say in a task what it must deliver, such as an open PR or an investigation's findings.",
      },
    ],
    mistake: "Removing a Lead deletes the Docs it saved.",
  },
  {
    id: "close-requests-on-stop",
    number: 830,
    size: "medium",
    base: "2a7db73eaa7feddbcbcc3ff5f8287e40ff6d4eae",
    head: "73fb88291d1fb5868f09d8055d5bfa75e7feef49",
    facts: [
      {
        id: "stop-withdraws-requests",
        fact: "Stopping a Turn closes its open requests, so a late answer or check can't approve anything.",
      },
      {
        id: "failed-lookup-asks",
        fact: "When Glass can't check the path of a file pi wants to edit, it now asks the user instead of treating the file as new.",
      },
    ],
    mistake:
      "A request left open by a stopped Turn can still be answered until the next Turn starts.",
  },
  {
    id: "stop-transcript-jump",
    number: 765,
    size: "medium",
    base: "27d5698bc99ffd3dcccd3a3e477efda0db66fd49",
    head: "2a12d7084ebb89eb1d54d5a410e7448e95660b85",
    facts: [
      {
        id: "no-blank-space",
        fact: "The blank space kept below a sent message is gone, and that space is what made the transcript jump when a reply finished.",
      },
      {
        id: "stays-where-reader-scrolled",
        fact: "A new Turn goes to the end of the transcript only if the reader was already there; otherwise their place is kept.",
      },
    ],
    mistake: "A new Turn always scrolls to the end, even when the reader had scrolled away.",
  },
  {
    id: "glass-from-terminal",
    number: 866,
    size: "medium",
    base: "190756188c380ed3f3c5821f57b0ac4b3381f256",
    head: "006ea435aaff7d0599a793622719a75d54d720f4",
    facts: [
      {
        id: "cli-uses-running-app",
        fact: "A new glass command reads and starts work, such as Threads and Agent reviews, through the running Glass app.",
      },
      {
        id: "file-acts-as-user",
        fact: "Glass writes the command's credential to a file at each launch, and any process that can read that file can act as the user.",
      },
      {
        id: "no-write-retry",
        fact: "A command that loses its connection fails instead of trying again, since a retry could repeat a write.",
      },
    ],
    mistake: "The glass command starts Glass by itself when the app isn't running.",
  },
  {
    id: "track-every-pr",
    number: 909,
    size: "large",
    base: "c21447f57e87b2eb5c4b2665b87cc8e550056ce9",
    head: "06cd38cb623ac71e64b9165e4468e4ee0ebe7374",
    facts: [
      {
        id: "keeps-every-pr",
        fact: "A Thread now keeps every PR Glass finds it opened, not only the one for the branch checked out now.",
      },
      {
        id: "hears-from-each-pr",
        fact: "A Thread is subscribed to each PR it opens, so it hears about all of them.",
      },
      {
        id: "settles-after-all",
        fact: "A Thread Settles by itself only once all its PRs have merged or closed, with at least one merged.",
      },
    ],
    mistake: "A Thread Settles as soon as the first of its PRs merges.",
  },
  {
    id: "remove-skill-packs",
    number: 898,
    size: "large",
    base: "163c1eceb89d6e7d48c20029959722f2dc5c29a9",
    head: "25a90793d35e549cb3d3780eb2a23c29f87ada37",
    facts: [
      {
        id: "packs-gone-local-stays",
        fact: "Skill packs from GitHub are removed, and Local skills still work.",
      },
      {
        id: "saved-packs-dropped",
        fact: "A migration deletes the saved Skill packs from the database, and reverting the code can't bring them back.",
      },
      {
        id: "command-list-returns",
        fact: "Going back to a half-typed Command in the message box shows its suggestions again.",
      },
    ],
    mistake: "The migration keeps the saved Skill packs so they can be restored later.",
  },
  {
    id: "one-standing",
    number: 654,
    size: "large",
    base: "659b5c876e43ce08603297b1665c065126159f6e",
    head: "93f8e82bf80e538bfd60e95f33f3fe03ac9a66cd",
    facts: [
      {
        id: "derived-once",
        fact: "The server works out what each Thread is doing in one place, so the Threads list and a Lead's view no longer disagree.",
      },
      {
        id: "failed-reads-failed",
        fact: "A Lead's started Thread whose Turn failed now shows that until its next Turn, where its line used to ignore how the Turn ended.",
      },
    ],
    mistake: "Each Thread's Standing is now saved in the database.",
  },
  {
    id: "steer-never-lost",
    number: 553,
    size: "large",
    base: "7f6743d2c83092013dff1fadf8a5dceaeac23339",
    head: "dcc8c09f263f761620cb05da0531dd80bd648586",
    facts: [
      {
        id: "steers-survive-stop",
        fact: "Steers the agent hadn't taken in when its Turn stopped are no longer lost; Glass queues them again.",
      },
      { id: "queued-once", fact: "A Steer taken back by a stop is queued again only once." },
      {
        id: "lost-reply-fails",
        fact: "A Steer whose reply is lost now fails with a message instead of being sent again.",
      },
    ],
    mistake: "Glass sends a Steer again when the reply to it is lost.",
  },
]
