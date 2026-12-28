import { Menu, type MenuController, MenuTrigger } from "@ui-sdk/react/menu"
import { Bookmark, X } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { MenuContent, MenuItem } from "@/components/ui/menu"
import { Age } from "./age"
import { readableText } from "./Mentions"
import type { StashedMessage } from "./messageStash"
import { imageSrc } from "./pastedImages"
import { plural } from "./plural"

const THUMBNAILS = 3

const TAB_HEIGHT = 28

const contentLine = ({ message, images }: StashedMessage["content"]) =>
  readableText(message).replaceAll(/\s+/g, " ").trim() || plural(images.length, "image")

const pressedDelete = (event: Event) =>
  event.target instanceof Element && event.target.closest("[data-delete-stashed]") !== null

function StashedRow(props: {
  stashed: StashedMessage
  onRestore: () => void
  onDelete: () => void
}) {
  const { stashedAt, content } = props.stashed
  const line = contentLine(content)

  return (
    <MenuItem
      aria-label={line}
      label={line}
      className="group/stashed"
      onKeyDown={(event) => {
        if (event.key !== "Delete" && event.key !== "Backspace") return
        event.preventDefault()

        if (event.repeat) return
        const { nextElementSibling, previousElementSibling } = event.currentTarget
        const neighbour = nextElementSibling ?? previousElementSibling

        if (neighbour instanceof HTMLElement) neighbour.focus()
        props.onDelete()
      }}
      onSelect={(event) => {
        if (pressedDelete(event)) {
          event.preventDefault()
          props.onDelete()
        } else props.onRestore()
      }}
    >
      <span className="min-w-0 flex-1 truncate">{line}</span>
      {content.images.slice(0, THUMBNAILS).map((image, index) => (
        <img
          key={index}
          src={imageSrc(image.mediaType, image.data)}
          alt=""
          className="size-5 shrink-0 rounded border object-cover"
        />
      ))}
      <Age at={stashedAt} className="shrink-0 text-xs text-muted-foreground tabular-nums" />
      <span
        data-delete-stashed
        aria-hidden
        className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 group-data-highlighted/stashed:opacity-100 hover:bg-foreground/10 hover:text-foreground"
      >
        <X className="size-3.5" />
      </span>
    </MenuItem>
  )
}

export function StashMenu(props: {
  stash: ReadonlyArray<StashedMessage>
  menu: MenuController
  messageBox: () => HTMLElement
  onRestore: (stashed: StashedMessage) => void
  onDelete: (stashed: StashedMessage) => void
}) {
  const { stash } = props
  const [row, setRow] = useState<HTMLElement | null>(null)

  return (
    <div ref={setRow} className="mx-6 -mb-px flex justify-end px-3">
      <Menu controller={props.menu}>
        <MenuTrigger
          aria-label={`Stashed messages: ${stash.length}`}
          aria-keyshortcuts="Meta+S Control+S"
          style={{ height: TAB_HEIGHT }}
          render={
            <Button
              variant="bare"
              className="flex cursor-pointer items-center gap-1.5 rounded-t-lg border border-b-0 bg-card px-2.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:opacity-0"
            />
          }
        >
          <Bookmark className="size-3.5" />
          Stash
          <span
            key={stash.length}
            className="text-xs tabular-nums transition-[opacity,translate] duration-180 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none"
          >
            {stash.length}
          </span>
        </MenuTrigger>
        <MenuContent
          aria-label="Stashed messages"
          side="top"
          align="start"
          sideOffset={1 - TAB_HEIGHT}
          anchor={row}
          finalFocus={props.messageBox}
          className="flex max-h-[min(20rem,var(--available-height))] w-(--anchor-width) flex-col rounded-b-none border border-b-0 bg-card shadow-none ring-0"
        >
          <div className="flex shrink-0 items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground">
            <Bookmark className="size-3.5" />
            Stash <span className="tabular-nums">{stash.length}</span>
          </div>
          <div className="min-h-0 overflow-y-auto">
            {stash.map((stashed) => (
              <StashedRow
                key={stashed.id}
                stashed={stashed}
                onRestore={() => props.onRestore(stashed)}
                onDelete={() => props.onDelete(stashed)}
              />
            ))}
          </div>
        </MenuContent>
      </Menu>
    </div>
  )
}
