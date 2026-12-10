import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname } from "node:path"

// A stand-in daemon on the socket the client uses: it reads the request to EOF
// and answers like the real one, or reports invalid JSON as the real one does.
process.env.XDG_RUNTIME_DIR = mkdtempSync(`${tmpdir()}/socket-test-`)
const { rename, socketPath } = await import("../src/backend")

test("a request larger than the socket buffer reaches the daemon whole", async () => {
  mkdirSync(dirname(socketPath()), { recursive: true })
  const received: unknown[] = []
  const server = createServer((connection) => {
    const parts: Buffer[] = []
    connection.on("data", (part: Buffer) => parts.push(part))
    connection.on("end", () => {
      try {
        const request = JSON.parse(Buffer.concat(parts).toString())
        received.push(request)
        connection.end(JSON.stringify({ ok: true, result: {} }) + "\n")
      } catch {
        connection.end(JSON.stringify({ ok: false, error: "daemon received invalid JSON" }) + "\n")
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(socketPath(), resolve))
  try {
    const title = "Förklara denna dokumentation ".repeat(4000) // ~120 KB, non-ASCII
    await rename("conversation-id", title)
    expect((received[0] as { title?: string })?.title).toBe(title)
  } finally {
    server.close()
  }
})
