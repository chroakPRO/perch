import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Exit code with which the app asks to be started again (F5 or /restart). */
export const RESTART_CODE = 75

/**
 * Run the app as a child process and start it again whenever it exits with
 * RESTART_CODE, reopening the chat it wrote to CHATGPT_TUI_RESTART_FILE, so new
 * code loads without leaving the pane. Any other exit ends the supervisor too.
 */
export async function supervise(entry: string, args: string[]): Promise<never> {
  const file = join(tmpdir(), `chatgpt-tui-restart-${process.pid}`)
  let child: ReturnType<typeof Bun.spawn> | null = null
  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => { child?.kill(signal); process.exit(128 + (signal === "SIGTERM" ? 15 : 1)) })
  }
  let argv = args
  for (;;) {
    child = Bun.spawn([process.execPath, entry, ...argv], {
      stdio: ["inherit", "inherit", "inherit"],
      env: { ...process.env, CHATGPT_TUI_RESTART_FILE: file },
    })
    const code = await child.exited
    if (code !== RESTART_CODE) {
      rmSync(file, { force: true })
      process.exit(code ?? 1)
    }
    let id = ""
    try { id = readFileSync(file, "utf8").trim() } catch {}
    argv = id ? ["--resume", id] : []
  }
}
