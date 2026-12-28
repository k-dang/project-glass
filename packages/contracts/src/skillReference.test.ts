import { expect, it } from "vite-plus/test"
import { skillReferences } from "./skillReference"

const referenced = (text: string) =>
  skillReferences(text, new Set(["greet", "team:greet", "next.js"])).map(({ start, end }) =>
    text.slice(start, end),
  )

it("finds each offered skill named after a $, wherever it stands as a word", () => {
  expect(referenced("$greet Ada, then **$team:greet** and\n$greet.")).toEqual([
    "$greet",
    "$team:greet",
    "$greet",
  ])
  expect(referenced('use ($greet or "$team:greet")')).toEqual(["$greet", "$team:greet"])
  expect(referenced("Try $next.js. Then **$next.js**, please")).toEqual(["$next.js", "$next.js"])
  expect(referenced("Pay $5, set $HOME and run $greeter")).toEqual([])
  expect(referenced("a$greet $greet/notes.md $greet-all")).toEqual([])
})
