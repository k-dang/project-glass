import { Thread } from "@glass/contracts"
import { Schema, Struct } from "effect"

export const ToldThread = Schema.Struct(Struct.omit(Thread.fields, ["question"]))
