import { PageEditor, type PageNote, type PagePart, PageRect } from "@glass/contracts"
import { Match, Schema } from "effect"

type PaneShows =
  | { readonly tag: "nothing" }
  | { readonly tag: "stopped" }
  | { readonly tag: "page" }

export type NoteEditor =
  | {
      readonly tag: "drafting"
      readonly of: PageEditor
      readonly part: PagePart
      readonly text: string
      readonly rect: PageRect
    }
  | {
      readonly tag: "editing"
      readonly of: PageEditor
      readonly note: PageNote
      readonly text: string
      readonly rect: PageRect
    }

export type PaneNotes = { readonly tag: "reading" } | { readonly tag: "picking" } | NoteEditor

interface BrowserPaneState {
  readonly shows: PaneShows
  readonly address: string | null
  readonly bar: string
  readonly notes: PaneNotes
}

export type BrowserPaneEvent =
  | { readonly type: "opened"; readonly address: string }
  | { readonly type: "failed"; readonly sandboxStopped: boolean }
  | { readonly type: "navigated"; readonly url: string }
  | { readonly type: "loaded" }
  | { readonly type: "pickToggled"; readonly on: boolean }
  | { readonly type: "escaped" }
  | {
      readonly type: "chose"
      readonly pick: number
      readonly part: PagePart
      readonly rect: PageRect
    }
  | { readonly type: "noteOpened"; readonly note: PageNote; readonly rect: PageRect }
  | { readonly type: "moved"; readonly of: PageEditor; readonly rect: PageRect }
  | { readonly type: "typed"; readonly text: string }
  | { readonly type: "closed"; readonly of: PageEditor }

const reading: PaneNotes = { tag: "reading" }

const picking: PaneNotes = { tag: "picking" }

const sameRect = Schema.toEquivalence(PageRect)

const sameEditor = Schema.toEquivalence(PageEditor)

export const canPick = (state: BrowserPaneState) =>
  state.shows.tag === "page" && state.address !== null

export const noteEditorOf = (notes: PaneNotes) =>
  notes.tag === "drafting" || notes.tag === "editing" ? notes : null

const withoutFragment = (address: string) => address.split("#", 1)[0]

const withNotes = (state: BrowserPaneState, notes: PaneNotes) =>
  state.notes === notes ? state : { ...state, notes }

export const browserPane = (state: BrowserPaneState, event: BrowserPaneEvent): BrowserPaneState => {
  const { notes } = state
  const open = noteEditorOf(notes)

  return Match.value(event).pipe(
    Match.withReturnType<BrowserPaneState>(),
    Match.discriminatorsExhaustive("type")({
      opened: ({ address }) => ({
        ...state,
        shows: { tag: "page" },
        bar: address,
        notes: reading,
      }),

      failed: ({ sandboxStopped }) =>
        sandboxStopped
          ? { ...state, shows: { tag: "stopped" }, notes: reading }
          : { ...state, shows: { tag: "page" } },

      navigated: ({ url }) => {
        const address = url === "about:blank" ? null : url

        const samePage =
          address !== null &&
          state.address !== null &&
          withoutFragment(address) === withoutFragment(state.address)

        return {
          shows: address === null ? state.shows : { tag: "page" },
          address,
          bar: address ?? "",
          notes: samePage && open !== null ? open : reading,
        }
      },

      loaded: () => withNotes(state, reading),

      pickToggled: ({ on }) => {
        if (on) return notes.tag === "reading" && canPick(state) ? withNotes(state, picking) : state

        return notes.tag === "picking" ? withNotes(state, reading) : state
      },

      escaped: () => withNotes(state, reading),

      chose: ({ pick, part, rect }) =>
        canPick(state)
          ? withNotes(state, {
              tag: "drafting",
              of: { type: "drafting", pick },
              part,
              text: "",
              rect,
            })
          : state,

      noteOpened: ({ note, rect }) =>
        open === null
          ? withNotes(state, {
              tag: "editing",
              of: { type: "editing", id: note.id },
              note,
              text: note.text,
              rect,
            })
          : state,

      moved: ({ of, rect }) =>
        open === null || !sameEditor(open.of, of) || sameRect(open.rect, rect)
          ? state
          : withNotes(state, { ...open, rect }),

      typed: ({ text }) => (open === null ? state : withNotes(state, { ...open, text })),

      closed: ({ of }) => (open?.of === of ? withNotes(state, reading) : state),
    }),
  )
}

export const browserPaneOf = (address: string | null): BrowserPaneState => {
  const blank: BrowserPaneState = {
    shows: { tag: "nothing" },
    address: null,
    bar: "",
    notes: reading,
  }

  return address === null ? blank : browserPane(blank, { type: "opened", address })
}
