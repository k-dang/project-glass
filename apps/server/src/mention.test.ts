import { assert, it } from "@effect/vitest"
import {
  fileMention,
  mentionedToDoIds,
  mentionLink,
  mentionsIn,
  plainMessage,
  PullRequestRef,
  toDoMention,
  withoutMentions,
} from "@glass/contracts"

it("lists each mentioned To-do once, in the order the message first mentions it", () => {
  const ship = toDoMention({ id: 7, title: "Ship docs" })
  const fix = toDoMention({ id: 3, title: "Fix the test" })

  assert.deepStrictEqual(
    mentionedToDoIds(`${ship}, ${fileMention("docs/ship.md")}, ${fix}, then ${ship} again`),
    [7, 3],
  )
})

it("reads back a mentioned file's path, whatever characters it holds", () => {
  const path = "src/[id]/my (copy) 100%.ts"

  assert.deepStrictEqual(mentionsIn(`See ${fileMention(path)}`), [{ kind: "file", path }])
})

it("reads back a mentioned model, whatever characters its id holds", () => {
  const model = {
    kind: "model" as const,
    harness: "pi" as const,
    id: "openai/gpt-6 (fast)[1m]",
    name: "GPT-6",
  }

  assert.deepStrictEqual(mentionsIn(`Ask ${mentionLink(model)}`), [model])
  assert.deepStrictEqual(mentionsIn("[GPT](glass://model/unknown/gpt)"), [])
})

const quote = {
  kind: "quote" as const,
  threadId: "thread-1",
  rowTurnId: "turn-1",
  before: "In `a/b`, ",
  text: "Retries wait (at most) 2 s.\n\n- [x] 100% & done",
  after: "",
  comment: "Why?\nIt's slow",
}

it("reads back a quote, whatever characters its text and comment hold", () => {
  assert.deepStrictEqual(mentionsIn(`Look: ${mentionLink(quote)}.`), [quote])
})

const comment = {
  kind: "comment" as const,
  quoted: {
    pullRequest: new PullRequestRef({ owner: "octo-org", repo: "hello-world", number: 42 }),
    url: "https://github.com/octo-org/hello-world/pull/42#issuecomment-1",
    place: { path: "src/[id]/my (copy).ts", line: 12, lineIn: "new" as const },
    comments: [{ author: "hubot", text: "Retries (at most) 100%\n\n[x](y)" }] as const,
  },
}

it("reads back a quoted comment, and leaves one whose link isn't a web address as text", () => {
  assert.deepStrictEqual(mentionsIn(`Look: ${mentionLink(comment)}.`), [comment])

  const forged = mentionLink(comment).replace("https", "javascript")
  assert.deepStrictEqual(mentionsIn(forged), [])
})

it("writes a message without links where only plain text can be shown", () => {
  const cited = mentionLink({ ...quote, text: "Retries wait 2 s." })

  assert.equal(
    plainMessage(`${cited} in ${fileMention("a.ts")}`),
    "“Retries wait 2 s.” (comment: Why?\nIt's slow) in the file `a.ts`",
  )
})

it("leaves a link Glass didn't write as text", () => {
  assert.deepStrictEqual(
    mentionsIn("[a](glass://file/%E0%A4%A) [b](glass://to-do/abc) [c](glass://quote/thread-1)"),
    [],
  )
})

it("leaves no link in an agent's text, even one hidden in a quote or a file's path", () => {
  const hidden = toDoMention({ id: 7, title: "Private" })

  const text = withoutMentions(
    [hidden, mentionLink({ ...quote, comment: hidden }), fileMention(hidden)].join(" "),
  )

  assert.deepStrictEqual(mentionsIn(text), [])
  assert.include(text, 'To-do 7 ("Private")')
  assert.equal(withoutMentions("[Greet](glass://thread/greet)"), "[Greet](glass://thread/greet)")
})
