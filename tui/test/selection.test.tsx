import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"

// A cached chat for the app to show, and a stub backend.
const data = mkdtempSync(join(tmpdir(), "gpt-tui-"))
mkdirSync(join(data, "chatgpt-web", "conversations"), { recursive: true })
writeFileSync(join(data, "chatgpt-web", "active-conversation.json"), JSON.stringify({ conversation_id: "fixture" }))
writeFileSync(join(data, "chatgpt-web", "conversations", "fixture.json"), JSON.stringify({
  id: "fixture", title: "Fixture chat",
  messages: [
    { role: "user", text: "hello there", content_type: "text" },
    { role: "assistant", text: "General Kenobi answer", content_type: "text" },
  ],
}))
process.env.XDG_DATA_HOME = data
const clipboard = join(data, "clipboard.txt")
process.env.GPT_TUI_CLIPBOARD_FILE = clipboard
process.env.CHATGPT_WEB_BIN = "/usr/bin/false"
process.env.XDG_RUNTIME_DIR = "/nonexistent-chatgpt-web-test"
const { App } = await import("../src/app")

test("dragging across the screen copies messages, not interface labels", async () => {
  const setup = await testRender(() => <App resume />, { width: 50, height: 20 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  await setup.renderOnce()
  if (process.env.SHOW_FRAME) console.log(setup.captureCharFrame())
  await setup.mockMouse.pressDown(5, 5)
  await setup.renderOnce()
  await setup.mockMouse.moveTo?.(48, 18)
  await setup.mockMouse.drag(5, 5, 48, 18)
  await setup.renderOnce()
  await setup.renderOnce()
  const selected = setup.renderer.getSelection()?.getSelectedText() ?? ""
  if (process.env.SHOW_FRAME) console.log(JSON.stringify(selected))
  expect(selected).toContain("General Kenobi answer")
  for (const label of ["new chat", "copy", "Copy", "Ask a follow-up", "choose model", "ctrl+p", "commands"]) {
    expect(selected).not.toContain(label)
  }
  // Releasing the mouse copies that same clean text.
  await setup.mockMouse.release(48, 18)
  await new Promise((resolve) => setTimeout(resolve, 100))
  const copied = await Bun.file(clipboard).text()
  expect(copied).toContain("General Kenobi answer")
  expect(copied).not.toContain("Ask a follow-up")
  setup.renderer.destroy()
})

test("each answer has a visible Copy button that copies it", async () => {
  const setup = await testRender(() => <App resume />, { width: 50, height: 20 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  await setup.renderOnce()
  const lines = setup.captureCharFrame().split("\n")
  if (process.env.SHOW_FRAME) console.log(lines.join("\n"))
  const row = lines.findIndex((line) => line.includes("Gippity") && line.includes("⧉ Copy"))
  expect(row).toBeGreaterThan(-1)
  await Bun.write(clipboard, "")
  await setup.mockMouse.click(lines[row]!.indexOf("⧉ Copy") + 2, row)
  await new Promise((resolve) => setTimeout(resolve, 100))
  await setup.renderOnce()
  expect(await Bun.file(clipboard).text()).toBe("General Kenobi answer")
  expect(setup.captureCharFrame()).toContain("✓ Copied")
  setup.renderer.destroy()
})

test("a drafted message has its own Copy button that copies only the draft", async () => {
  writeFileSync(join(data, "chatgpt-web", "conversations", "fixture.json"), JSON.stringify({
    id: "fixture", title: "Fixture chat",
    messages: [
      { role: "user", text: "write it", content_type: "text" },
      { role: "assistant", text: 'Send this:\n\n<WritingBlock id="1" variant="chat_message">Hi team,\n\nThe update is done.</WritingBlock>\n\nGood luck.', content_type: "text" },
    ],
  }))
  const setup = await testRender(() => <App resume />, { width: 60, height: 24 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  await setup.renderOnce()
  const lines = setup.captureCharFrame().split("\n")
  if (process.env.SHOW_FRAME) console.log(lines.join("\n"))
  expect(lines.join("\n")).not.toContain("WritingBlock")
  const row = lines.findIndex((line) => line.includes("Draft") && line.includes("⧉ Copy"))
  expect(row).toBeGreaterThan(-1)
  await Bun.write(clipboard, "")
  await setup.mockMouse.click(lines[row]!.indexOf("⧉ Copy") + 2, row)
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(await Bun.file(clipboard).text()).toBe("Hi team,\n\nThe update is done.")
  setup.renderer.destroy()
})

test("only the latest answer shows Copy; a draft-only answer relies on the draft's button", async () => {
  writeFileSync(join(data, "chatgpt-web", "conversations", "fixture.json"), JSON.stringify({
    id: "fixture", title: "Fixture chat",
    messages: [
      { role: "user", text: "first", content_type: "text" },
      { role: "assistant", text: "Older answer", content_type: "text" },
      { role: "user", text: "write it", content_type: "text" },
      { role: "assistant", text: '<WritingBlock id="1" variant="chat_message">Only a draft.</WritingBlock>', content_type: "text" },
      { role: "user", text: "again", content_type: "text" },
      { role: "assistant", text: "Latest answer", content_type: "text" },
    ],
  }))
  const setup = await testRender(() => <App resume />, { width: 60, height: 40 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  const copies = frame.split("\n").filter((line) => line.includes("⧉ Copy"))
  // One on the draft, one on the latest answer's footer.
  expect(copies).toHaveLength(2)
  expect(copies.some((line) => line.includes("Draft"))).toBe(true)
  // Hovering an older answer shows its Copy too.
  const lines = frame.split("\n")
  const older = lines.findIndex((line) => line.includes("Older answer"))
  await setup.mockMouse.moveTo(lines[older]!.indexOf("Older") + 2, older)
  await new Promise((resolve) => setTimeout(resolve, 30))
  await setup.renderOnce()
  expect(setup.captureCharFrame().split("\n").filter((line) => line.includes("⧉ Copy"))).toHaveLength(3)
  setup.renderer.destroy()
})

test("the chat name sits in the middle of the empty input and typing hides it", async () => {
  const setup = await testRender(() => <App resume />, { width: 80, height: 24 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  await setup.renderOnce()
  const row = setup.captureCharFrame().split("\n").find((line) => line.includes("Ask a follow-up"))!
  if (process.env.SHOW_FRAME) console.log(row)
  const at = row.indexOf("Fixture chat")
  expect(at).toBeGreaterThan(row.indexOf("Ask a follow-up") + "Ask a follow-up".length)
  expect(Math.abs(at + "Fixture chat".length / 2 - 40)).toBeLessThanOrEqual(2)
  await setup.mockInput.typeText("hej")
  await new Promise((resolve) => setTimeout(resolve, 50))
  await setup.renderOnce()
  expect(setup.captureCharFrame()).not.toContain("Fixture chat")
  setup.renderer.destroy()
})
