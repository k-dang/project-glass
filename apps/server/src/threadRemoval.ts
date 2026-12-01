import { Data, Option } from "effect"

export type Removal = Data.TaggedEnum<{
  Active: {}
  Removing: {}
  Failed: { readonly reason: string }
  Removed: {}
}>

export const Removal = Data.taggedEnum<Removal>()

export type RemovalEvent = Data.TaggedEnum<{
  Remove: {}
  Finish: {}
  Fail: { readonly reason: string }
}>

export const RemovalEvent = Data.taggedEnum<RemovalEvent>()

export const removalAfter = (removal: Removal, event: RemovalEvent): Option.Option<Removal> =>
  RemovalEvent.$match(event, {
    Remove: () =>
      Removal.$is("Active")(removal) || Removal.$is("Failed")(removal)
        ? Option.some(Removal.Removing())
        : Option.none(),
    Finish: () =>
      Removal.$is("Removing")(removal) ? Option.some(Removal.Removed()) : Option.none(),
    Fail: ({ reason }) =>
      Removal.$is("Removing")(removal) ? Option.some(Removal.Failed({ reason })) : Option.none(),
  })
