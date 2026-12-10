import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"

const data = mkdtempSync(join(tmpdir(), "gpt-find-"))
mkdirSync(join(data, "chatgpt-web", "conversations"), { recursive: true })
writeFileSync(join(data, "chatgpt-web", "active-conversation.json"), JSON.stringify({ conversation_id: "long" }))
const messages = [
  { role: "user", text: "how do I restart apache", content_type: "text" },
  { role: "assistant", text: "Run this:\n\n```bash\nsudo systemctl restart apache2\n```\n\nThen check it.", content_type: "text" },
]
for (let i = 0; i < 12; i++) {
  messages.push({ role: "user", text: `filler question ${i}`, content_type: "text" })
  messages.push({ role: "assistant", text: `Filler answer ${i}\n\nmore text`, content_type: "text" })
}
writeFileSync(join(data, "chatgpt-web", "conversations", "long.json"), JSON.stringify({ id: "long", title: "Long chat", messages }))
process.env.XDG_DATA_HOME = data
process.env.CHATGPT_WEB_BIN = "/usr/bin/false"
process.env.XDG_RUNTIME_DIR = "/nonexistent-chatgpt-web-test"
const { App } = await import("../src/app")

const settle = async (setup: any) => {
  for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 60)); await setup.renderOnce() }
}

test("Ctrl+F finds text scrolled out of view, counts and highlights it", async () => {
  const setup = await testRender(() => <App resume />, { width: 60, height: 20 })
  await settle(setup)
  expect(setup.captureCharFrame()).not.toContain("systemctl restart") // starts at the bottom
  setup.mockInput.pressKey("f", { ctrl: true })
  await setup.mockInput.typeText("restart")
  await settle(setup)
  const frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  expect(frame).toContain("1/2")
  expect(frame).toContain("restart apache")
  // The visible match is drawn with the highlight background.
  const spans: any = setup.captureSpans()
  const highlighted = spans.lines.flatMap((line: any) => line.spans)
    .filter((span: any) => span.bg?.toString() === "rgba(0.90, 0.75, 0.48, 1.00)")
    .map((span: any) => span.text.toLowerCase())
  expect(highlighted).toContain("restart")
  // Enter moves to the next match, in the code block.
  setup.mockInput.pressEnter()
  await settle(setup)
  expect(setup.captureCharFrame()).toContain("2/2")
  expect(setup.captureCharFrame()).toContain("systemctl restart apache2")
  const codeLine = (setup.captureSpans() as any).lines.find((line: any) =>
    line.spans.map((span: any) => span.text).join("").includes("systemctl restart"))
  const codeHits = codeLine.spans.filter((span: any) => span.bg?.toString() === "rgba(0.90, 0.75, 0.48, 1.00)")
  expect(codeHits.map((span: any) => span.text).join("")).toBe("restart")
  setup.mockInput.pressEscape?.()
  setup.renderer.destroy()
})
