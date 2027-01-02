import { Schema } from "effect"

export const Theme = Schema.Literals(["glass", "charcoal", "catppuccin", "linear", "vercel"])

export type Theme = typeof Theme.Type

export const TextFont = Schema.Literals(["geist", "inter"])

export type TextFont = typeof TextFont.Type

export const CodeFont = Schema.Literals(["system", "geist-mono", "jetbrains-mono"])

export type CodeFont = typeof CodeFont.Type

export const ColorSchemePreference = Schema.Literals(["system", "light", "dark"])

export type ColorSchemePreference = typeof ColorSchemePreference.Type
