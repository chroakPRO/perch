import { expect, test } from "bun:test"
import { splitMarkdown } from "../src/segments"

test("splits prose and closed code blocks", () => {
  expect(splitMarkdown("Hi **there**\n\n```python\nx = 1\n```\n\nBye")).toEqual([
    { kind: "prose", text: "Hi **there**" },
    { kind: "code", language: "python", code: "x = 1", open: false },
    { kind: "prose", text: "Bye" },
  ])
})

test("an unclosed fence while streaming is an open code segment", () => {
  expect(splitMarkdown("Run:\n```bash\necho hi")).toEqual([
    { kind: "prose", text: "Run:" },
    { kind: "code", language: "bash", code: "echo hi", open: true },
  ])
})

test("a shorter or different fence does not close a block", () => {
  expect(splitMarkdown("````md\n```js\nx\n```\n````")).toEqual([
    { kind: "code", language: "md", code: "```js\nx\n```", open: false },
  ])
})
