import { assert, it } from "@effect/vitest"
import { lineFramer } from "./lineFramer"

it("keeps Unicode separators inside JSON and splits records only at LF", () => {
  const frame = lineFramer()
  assert.deepStrictEqual(frame('{"text":"a\u2028'), [])
  assert.deepStrictEqual(frame('b\u2029c"}\r'), [])
  assert.deepStrictEqual(frame('\n{}\n{"next"'), ['{"text":"a\u2028b\u2029c"}', "{}"])
  assert.deepStrictEqual(frame(":1}\n"), ['{"next":1}'])
})
