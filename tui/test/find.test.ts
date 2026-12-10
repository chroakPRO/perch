import { expect, test } from "bun:test"
import { findMatches, highlightSpans, matchRanges } from "../src/find"

test("finds every case-insensitive match with its message and line", () => {
  expect(findMatches(["Restart apache", "no", "a\nrestart b RESTART"], "restart")).toEqual([
    { message: 0, start: 0, line: 0 },
    { message: 2, start: 2, line: 1 },
    { message: 2, start: 12, line: 1 },
  ])
  expect(findMatches(["x"], "")).toEqual([])
})

test("ranges for code highlighting", () => {
  expect(matchRanges("docker restart x; restart", "restart")).toEqual([[7, 14], [18, 25]])
})

test("marks matches inside and across spans", () => {
  const mark = (span: { text: string; hit?: boolean }) => ({ ...span, hit: true })
  expect(highlightSpans([{ text: "I'd start by restarting" }], "restart", mark)).toEqual([
    { text: "I'd start by " }, { text: "restart", hit: true }, { text: "ing" },
  ])
  expect(highlightSpans([{ text: "res" }, { text: "tart now" }], "restart", mark)).toEqual([
    { text: "res", hit: true }, { text: "tart", hit: true }, { text: " now" },
  ])
})
