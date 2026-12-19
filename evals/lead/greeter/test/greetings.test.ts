import assert from "node:assert/strict"
import { test } from "node:test"
import { greet, isLanguage } from "../src/greetings.ts"

test("greets in English by default", () => {
  assert.equal(greet("ada"), "Hello, Ada!")
})

test("greets in French", () => {
  assert.equal(greet("ada", "fr"), "Bonjour, Ada!")
})

test("greets in Spanish", () => {
  assert.equal(greet("ada", "es"), "Hola, Ada!")
})

test("doesn't know other languages", () => {
  assert.equal(isLanguage("xx"), false)
})
