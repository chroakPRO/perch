import { afterAll, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"

const data = mkdtempSync(join(tmpdir(), "gpt-answers-"))
mkdirSync(join(data, "chatgpt-web", "conversations"), { recursive: true })
writeFileSync(join(data, "chatgpt-web", "active-conversation.json"), JSON.stringify({ conversation_id: "c" }))
writeFileSync(join(data, "chatgpt-web", "conversations", "c.json"), JSON.stringify({
  id: "c", title: "Disk errors", messages: [
    { role: "user", text: "why does fsck say bad superblock", content_type: "text" },
    { role: "assistant", text: "The superblock is damaged.\n\nCheck the disk first.\n\nThen look at dmesg.\n\nTry a backup superblock.", content_type: "text" },
  ],
}))
writeFileSync(join(data, "chatgpt-web", "tui-settings.json"), JSON.stringify({ view: "answers" }))
// A CLI that answers every command with an empty result, so no error toast covers the chat.
const cli = join(data, "chatgpt-web-stub")
writeFileSync(cli, "#!/bin/sh\necho '{}'\n")
chmodSync(cli, 0o755)
process.env.CHATGPT_WEB_BIN = cli
process.env.XDG_RUNTIME_DIR = "/nonexistent-chatgpt-web-test"
const { App } = await import("../src/app")
// This process runs every test file: leave XDG_DATA_HOME as the others set it.
const before = process.env.XDG_DATA_HOME
afterAll(() => { process.env.XDG_DATA_HOME = before })

const settle = async (setup: any) => {
  for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 40)); await setup.renderOnce() }
}

test("answers only: just the answers, and the input slides in on hover or typing", async () => {
  // Other test files in this process set XDG_DATA_HOME too: use ours.
  process.env.XDG_DATA_HOME = data
  const setup = await testRender(() => <App resume />, { width: 60, height: 16 })
  await settle(setup)
  let frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  expect(frame).toContain("Try a backup superblock") // below any startup toast
  expect(frame).not.toContain("why does fsck") // your own messages are hidden
  expect(frame.trimEnd().split("\n").at(-1)).toMatch(/^ ›/) // one quiet line at the bottom
  expect(frame).not.toContain("Ask a follow-up") // input tucked away

  // Hover the bottom strip: the input slides up. Leave: it goes again.
  const strip = frame.split("\n").findIndex((line) => /^ ›/.test(line))
  await setup.mockMouse.moveTo(10, strip)
  await settle(setup)
  frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  expect(frame).toContain("Ask a follow-up")
  await setup.mockMouse.moveTo(10, 1)
  await new Promise((r) => setTimeout(r, 800))
  await settle(setup)
  expect(setup.captureCharFrame()).not.toContain("Ask a follow-up")

  // Typing opens it and keeps it open.
  await setup.mockInput.typeText("dmesg shows I/O error")
  await settle(setup)
  await new Promise((r) => setTimeout(r, 800))
  await settle(setup)
  expect(setup.captureCharFrame()).toContain("dmesg shows I/O error")

  // Find searches the answers only.
  setup.mockInput.pressKey("f", { ctrl: true })
  await setup.mockInput.typeText("fsck")
  await settle(setup)
  expect(setup.captureCharFrame()).toContain("no matches")
  setup.renderer.destroy()
})
