// Download every grammar in parsers-config.ts into parsers/<filetype>/:
// the wasm, plus the highlight queries joined in order (dependencies first).
// Skips grammars already vendored unless --force. Run: bun scripts/fetch-parsers.ts
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import config from "../parsers-config"

const ROOT = join(import.meta.dir, "..", "parsers")
const force = process.argv.includes("--force")

async function get(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url, { redirect: "follow" })
  if (!response.ok) throw new Error(`${response.status} ${url}`)
  return response.arrayBuffer()
}

for (const parser of config.parsers as { filetype: string; wasm: string; queries: { highlights: string[] } }[]) {
  const dir = join(ROOT, parser.filetype)
  const wasm = join(dir, `tree-sitter-${parser.filetype}.wasm`)
  if (existsSync(wasm) && !force) { console.log(`skip ${parser.filetype}`); continue }
  try {
    const binary = await get(parser.wasm)
    const queries = await Promise.all(parser.queries.highlights.map(async (url) => new TextDecoder().decode(await get(url))))
    mkdirSync(dir, { recursive: true })
    await Bun.write(wasm, binary)
    await Bun.write(join(dir, "highlights.scm"), queries.join("\n"))
    console.log(`ok   ${parser.filetype}`)
  } catch (error) {
    console.log(`FAIL ${parser.filetype}: ${(error as Error).message}`)
  }
}
