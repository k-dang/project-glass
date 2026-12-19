export const greetings = {
  en: "Hello",
  fr: "Bonjour",
  es: "Hola",
} as const

export type Language = keyof typeof greetings

export const defaultLanguage: Language = "en"

export const isLanguage = (value: string): value is Language => Object.hasOwn(greetings, value)

const capitalized = (name: string) => name[0].toUpperCase() + name.slice(1)

export const greet = (name: string, language: Language = defaultLanguage) =>
  `${greetings[language]}, ${capitalized(name)}!`
