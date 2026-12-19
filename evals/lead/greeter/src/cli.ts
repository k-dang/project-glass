import { parseArgs } from "node:util"
import { defaultLanguage, greet, isLanguage } from "./greetings.ts"

const help = `greet - a small program that you can use to greet people by their name

This program takes the name of a person, which you pass to it as an argument, and it
then prints a greeting for that person to the standard output of your terminal.

Usage:
  greet <name> [options]

Arguments:
  <name>           The name of the person that you would like the program to greet. The
                   name is required. If you do not pass a name there is nobody to greet.

Options:
  --lang <code>    The code of the language in which you would like the greeting to be
                   printed. You can pass "en" for English, "fr" for French, or "es" for
                   Spanish. If you do not pass this option, the program will use English,
                   because English is the language that the program uses by default.
  --help           Print this help text, which explains how you can use the program, and
                   then exit without greeting anybody.

Examples:
  greet Ada              Prints a greeting for Ada in English, the default language.
  greet Ada --lang fr    Prints a greeting for Ada in French, since "fr" was passed.

For more information about this program you can read the README file of the project.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { lang: { type: "string" }, help: { type: "boolean" } },
})

if (values.help) {
  process.stdout.write(help)
} else {
  const language = values.lang ?? defaultLanguage

  if (!isLanguage(language)) process.stderr.write(`Unknown language: ${language}. Using English.\n`)

  process.stdout.write(greet(positionals[0] ?? "", isLanguage(language) ? language : "en"))
}
