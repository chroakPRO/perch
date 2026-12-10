import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"

const data = mkdtempSync(join(tmpdir(), "gpt-theme-"))
process.env.CHATGPT_WEB_BIN = "/usr/bin/false"
process.env.XDG_RUNTIME_DIR = "/nonexistent-chatgpt-web-test"
const { App } = await import("../src/app")
// This process runs every test file: leave XDG_DATA_HOME as the others set it.
const before = process.env.XDG_DATA_HOME
afterAll(() => { process.env.XDG_DATA_HOME = before })

const settle = async (setup: any) => {
  for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 40)); await setup.renderOnce() }
}
// The top-left cell is the root box's background.
const cornerAlpha = (setup: any) => (setup.captureSpans() as any).lines[0].spans[0].bg.a

test("/theme switches between the black and transparent background and is saved", async () => {
  // Other test files in this process set XDG_DATA_HOME too: use ours for each launch.
  process.env.XDG_DATA_HOME = data
  const setup = await testRender(() => <App resume={false} />, { width: 60, height: 20 })
  await settle(setup)
  expect(cornerAlpha(setup)).toBe(1) // black by default

  await setup.mockInput.typeText("/theme transparent")
  setup.mockInput.pressEnter()
  await settle(setup)
  expect(cornerAlpha(setup)).toBe(0)
  expect(JSON.parse(readFileSync(join(data, "chatgpt-web", "tui-settings.json"), "utf8")).theme).toBe("transparent")
  setup.renderer.destroy()

  // A new launch keeps the choice.
  process.env.XDG_DATA_HOME = data
  const again = await testRender(() => <App resume={false} />, { width: 60, height: 20 })
  await settle(again)
  expect(cornerAlpha(again)).toBe(0)
  again.renderer.destroy()
})
