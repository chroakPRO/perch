import { afterAll, beforeEach, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"

// Point the backend at a stub so the app makes no real calls, and keep its
// settings in a scratch directory: never the user's real tui-settings.json.
const data = (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/gpt-tui-composer-`)
// This process runs every test file: set ours per test, and leave it as found.
const before = { data: process.env.XDG_DATA_HOME, bin: process.env.CHATGPT_WEB_BIN }
beforeEach(() => {
  process.env.XDG_DATA_HOME = data
  process.env.CHATGPT_WEB_BIN = "/usr/bin/false"
})
afterAll(() => {
  process.env.XDG_DATA_HOME = before.data
  process.env.CHATGPT_WEB_BIN = before.bin
})
process.env.CHATGPT_WEB_BIN = "/usr/bin/false"
process.env.XDG_RUNTIME_DIR = "/nonexistent-chatgpt-web-test"
const { App } = await import("../src/app")

test("long input wraps inside the composer and keeps the model control visible", async () => {
  const setup = await testRender(() => <App resume={false} />, { width: 44, height: 20 })
  await setup.renderOnce()
  await setup.mockInput.typeText("lk21asldkol1k24olk2ol4k12olk412olk4o12lk more words to wrap here")
  await new Promise((resolve) => setTimeout(resolve, 100))
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  const lines = frame.split("\n")
  const first = lines.findIndex((line) => line.includes("› lk21"))
  expect(first).toBeGreaterThan(-1)
  expect(frame).toContain("choose model")
  const end = lines.findIndex((line, index) => index > first && /\bhere\b/.test(line))
  expect(end).toBeGreaterThan(first)
  // Every composer row stays inside the pane, right padding included.
  for (const line of lines.slice(first, end + 1)) expect(line.trimEnd().length).toBeLessThanOrEqual(42)
  setup.renderer.destroy()
})

test("Cmd+A selects everything in the input box (kitty keyboard terminals)", async () => {
  const setup = await testRender(() => <App resume={false} />, { width: 44, height: 20, kittyKeyboard: true })
  await setup.renderOnce()
  await setup.mockInput.typeText("first draft text")
  await setup.mockInput.pressKey("a", { super: true })
  await setup.mockInput.typeText("x")
  await new Promise((resolve) => setTimeout(resolve, 50))
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  expect(frame).not.toContain("first draft")
  expect(frame).toMatch(/› x\s/)
  setup.renderer.destroy()
})

test("a draft taller than the box shows which lines are visible", async () => {
  const setup = await testRender(() => <App resume={false} />, { width: 44, height: 20, kittyKeyboard: true })
  await setup.renderOnce()
  await setup.mockInput.typeText("short")
  await new Promise((resolve) => setTimeout(resolve, 30))
  await setup.renderOnce()
  expect(setup.captureCharFrame()).not.toContain(" of ")
  for (let line = 1; line <= 14; line++) {
    await setup.mockInput.typeText(`line ${line}`)
    await setup.mockInput.pressEnter({ shift: true })
  }
  await new Promise((resolve) => setTimeout(resolve, 50))
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  expect(frame).toMatch(/↑ lines \d+–\d+ of 15/)
  setup.renderer.destroy()
})

test("a pasted image path shows as [Image #1] instead of the raw path", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs")
  const dir = mkdtempSync(`${require("node:os").tmpdir()}/paste-`)
  const image = `${dir}/rex-clipboard-00000000-0000-0000-0000-000000000001.png`
  writeFileSync(image, "png")
  const setup = await testRender(() => <App resume={false} />, { width: 140, height: 20 })
  await setup.renderOnce()
  await setup.mockInput.typeText("what is this ")
  await setup.mockInput.pasteBracketedText(image)
  await new Promise((resolve) => setTimeout(resolve, 50))
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  expect(frame).toContain("what is this [Image #1]")
  expect(frame).not.toContain("rex-clipboard")
  expect(frame).toContain("+1 file")
  // Sending turns the tag back into the file: it is attached, not sent as text.
  await setup.mockInput.pressEnter()
  await new Promise((resolve) => setTimeout(resolve, 50))
  await setup.renderOnce()
  const sent = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(sent)
  expect(sent).toContain("[image: rex-clipboard-00000000")
  expect(sent).toContain("what is this")
  expect(sent).not.toContain("[Image #1]")
  setup.renderer.destroy()
})

test("when the terminal gets focus back, typing goes to the input box", async () => {
  const setup = await testRender(() => <App resume={false} />, { width: 60, height: 20 })
  await setup.renderOnce()
  // Something else took focus (a click, a dialog that closed).
  setup.renderer.currentFocusedRenderable?.blur()
  // The quick terminal is shown: the terminal reports focus in.
  setup.renderer.stdin.emit("data", Buffer.from("\x1b[I"))
  await new Promise((resolve) => setTimeout(resolve, 30))
  await setup.mockInput.typeText("hello there")
  await new Promise((resolve) => setTimeout(resolve, 30))
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toContain("hello there")
  setup.renderer.destroy()
})
