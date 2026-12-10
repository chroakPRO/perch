import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// A stand-in app: the first run asks for a restart (saving a chat id when given
// one), the second records the arguments it got and quits with exit code 3.
function fakeApp(dir: string, chatId: string) {
  const entry = join(dir, "app.ts")
  writeFileSync(entry, `
    import { existsSync, writeFileSync } from "node:fs"
    const marker = ${JSON.stringify(join(dir, "ran"))}
    if (!existsSync(marker)) {
      writeFileSync(marker, "")
      writeFileSync(process.env.CHATGPT_TUI_RESTART_FILE!, ${JSON.stringify(chatId)})
      process.exit(75)
    }
    writeFileSync(${JSON.stringify(join(dir, "argv.json"))}, JSON.stringify(process.argv.slice(2)))
    process.exit(3)
  `)
  return entry
}

async function supervised(chatId: string) {
  const dir = mkdtempSync(join(tmpdir(), "restart-test-"))
  const entry = fakeApp(dir, chatId)
  const supervisor = Bun.spawn([process.execPath, "-e",
    `const { supervise } = await import(${JSON.stringify(join(import.meta.dir, "../src/restart.ts"))}); await supervise(${JSON.stringify(entry)}, ["--first"])`])
  const code = await supervisor.exited
  return { code, argv: JSON.parse(readFileSync(join(dir, "argv.json"), "utf8")) as string[] }
}

test("a restart reopens the chat that was open, and the final exit code passes through", async () => {
  const { code, argv } = await supervised("conv-123")
  expect(argv).toEqual(["--resume", "conv-123"])
  expect(code).toBe(3)
})

test("a restart from a new, unsaved chat starts a new chat", async () => {
  const { argv } = await supervised("")
  expect(argv).toEqual([])
})
