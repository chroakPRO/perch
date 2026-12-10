import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname } from "node:path"
import { testRender } from "@opentui/solid"

// A stand-in daemon that lists four chats and opens whichever is asked for.
process.env.CHATGPT_WEB_BIN = "/usr/bin/false"
process.env.XDG_RUNTIME_DIR = mkdtempSync(`${tmpdir()}/home-test-`)
process.env.XDG_DATA_HOME = mkdtempSync(`${tmpdir()}/home-data-`) // not your real settings
const { socketPath } = await import("../src/backend")
const { App } = await import("../src/app")

const now = Date.now() / 1000
const CHATS = [
  { id: "c1", title: "Packing list for the trip", update_time: now - 120 },
  { id: "c2", title: "Regex for dates", update_time: now - 3 * 3600 },
  { id: "c3", title: "Sourdough timing", update_time: now - 2 * 86400 },
  { id: "c4", title: "Fourth chat stays hidden", update_time: now - 9 * 86400 },
]

const opened: string[] = []
let server: ReturnType<typeof createServer>

beforeAll(async () => {
  mkdirSync(dirname(socketPath()), { recursive: true })
  server = createServer((connection) => {
    const parts: Buffer[] = []
    connection.on("data", (part: Buffer) => parts.push(part))
    connection.on("end", () => {
      const request = JSON.parse(Buffer.concat(parts).toString())
      let result: unknown = {}
      if (request.command === "list") result = { items: request.offset ? [] : CHATS }
      if (request.command === "show_normalized") {
        opened.push(request.conversation_id)
        result = { conversation: { id: request.conversation_id, title: "Regex for dates", messages: [{ role: "user", text: "opened chat body" }] } }
      }
      connection.end(JSON.stringify({ ok: true, result }) + "\n")
    })
  })
  await new Promise<void>((resolve) => server.listen(socketPath(), resolve))
})
afterAll(() => server.close())

test("the start screen lists the three latest chats and opens one on click", async () => {
  const setup = await testRender(() => <App resume={false} />, { width: 60, height: 30 })
  await new Promise((resolve) => setTimeout(resolve, 300))
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  expect(frame).toContain("Recent chats")
  expect(frame).toMatch(/Packing list for the trip\s+2m/)
  expect(frame).toMatch(/Regex for dates\s+3h/)
  expect(frame).toMatch(/Sourdough timing\s+2d/)
  expect(frame).not.toContain("Fourth chat")

  const row = frame.split("\n").findIndex((line) => line.includes("Regex for dates"))
  const column = frame.split("\n")[row].indexOf("Regex")
  await setup.mockMouse.click(column + 2, row)
  await new Promise((resolve) => setTimeout(resolve, 300))
  await setup.renderOnce()
  expect(opened).toEqual(["c2"])
  const after = setup.captureCharFrame()
  expect(after).toContain("opened chat body")
  expect(after).not.toContain("Recent")
  setup.renderer.destroy()
})

test("a short pane leaves the recent list out", async () => {
  const setup = await testRender(() => <App resume={false} />, { width: 60, height: 16 })
  await new Promise((resolve) => setTimeout(resolve, 200))
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  expect(frame).toContain("Ask anything")
  expect(frame).not.toContain("Recent")
  expect(frame).not.toContain("Packing list")
  setup.renderer.destroy()
})

test("↓ from an empty input highlights a recent chat and Enter opens it", async () => {
  opened.length = 0
  const setup = await testRender(() => <App resume={false} />, { width: 60, height: 30 })
  await new Promise((resolve) => setTimeout(resolve, 300))
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toMatch(/Recent chats\s+↓ pick/)
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressArrow("down") // stops at the last row
  setup.mockInput.pressArrow("up")
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  expect(frame).toMatch(/Recent chats\s+enter open/)
  expect(frame).toMatch(/┃\s+Regex for dates/)
  setup.mockInput.pressEnter()
  await new Promise((resolve) => setTimeout(resolve, 300))
  await setup.renderOnce()
  expect(opened).toEqual(["c2"])
  expect(setup.captureCharFrame()).toContain("opened chat body")
  setup.renderer.destroy()
})

test("typing leaves the recent list and goes into the input", async () => {
  const setup = await testRender(() => <App resume={false} />, { width: 60, height: 30 })
  await new Promise((resolve) => setTimeout(resolve, 300))
  setup.mockInput.pressArrow("down")
  await setup.mockInput.typeText("hi")
  await new Promise((resolve) => setTimeout(resolve, 50))
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  expect(frame).toContain("┃  hi")
  expect(frame).toMatch(/Recent chats\s+↓ pick/)
  setup.renderer.destroy()
})
