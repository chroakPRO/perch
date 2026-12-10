import { addDefaultParsers } from "@opentui/core"
import { existsSync } from "node:fs"
import { join } from "node:path"
import config from "../parsers-config"

// Grammars vendored in ../parsers: OpenCode's set (parsers-config.ts, fetched
// by scripts/fetch-parsers.ts) plus PowerShell, SQL and Dart. OpenTUI bundles
// JavaScript, TypeScript, TSX, Markdown and Zig itself.
const DIR = join(import.meta.dir, "..", "parsers")

const local = (name: string, highlights: string[] = [name], aliases: string[] = []) => ({
  filetype: name,
  aliases,
  wasm: join(DIR, name, `tree-sitter-${name}.wasm`),
  queries: { highlights: highlights.map((entry) => join(DIR, entry, "highlights.scm")) },
})

const manual = [
  local("python", ["python"], ["py"]),
  local("bash", ["bash"], ["sh", "shell", "zsh", "console", "shellsession"]),
  local("json", ["json"], ["jsonc"]),
  local("go"),
  local("rust", ["rust"], ["rs"]),
  local("c", ["c"], ["h"]),
  local("cpp", ["c", "cpp"], ["c++", "cc", "hpp"]),
  local("java"),
  local("html", ["html"], ["htm"]),
  local("css"),
  local("yaml", ["yaml"], ["yml"]),
  local("ruby", ["ruby"], ["rb"]),
  local("powershell", ["powershell"], ["ps1", "pwsh", "ps"]),
  local("sql", ["sql"], ["mysql", "postgresql", "postgres", "psql", "sqlite", "tsql", "plsql"]),
  local("dart"),
]
const covered = new Set(manual.map((parser) => parser.filetype))
const fromConfig = (config.parsers as { filetype: string; aliases?: string[] }[])
  .filter((parser) => !covered.has(parser.filetype))
  .map((parser) => local(parser.filetype, [parser.filetype], parser.aliases ?? []))

addDefaultParsers([...manual, ...fromConfig].filter((parser) => existsSync(parser.wasm)))

/** Names ChatGPT puts on fences, mapped to the filetypes above. */
const ALIASES: Record<string, string> = {
  py: "python", python3: "python", sh: "bash", shell: "bash", zsh: "bash", console: "bash",
  shellsession: "bash", jsonc: "json", rs: "rust", h: "c", "c++": "cpp", cc: "cpp", hpp: "cpp",
  htm: "html", yml: "yaml", rb: "ruby", ps1: "powershell", pwsh: "powershell", ps: "powershell",
  cs: "csharp", "c#": "csharp", kt: "kotlin", kts: "kotlin", hs: "haskell", jl: "julia", ml: "ocaml",
  clj: "clojure", cljs: "clojure", ex: "elixir", exs: "elixir", fs: "fsharp", "f#": "fsharp",
  makefile: "make", mk: "make", udiff: "diff", patch: "diff", tf: "hcl", terraform: "hcl",
  mysql: "sql", postgresql: "sql", postgres: "sql", psql: "sql", sqlite: "sql", tsql: "sql", plsql: "sql",
  svg: "xml", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", node: "javascript",
  ts: "typescript", tsx: "typescriptreact", md: "markdown", vimscript: "vim", viml: "vim",
}

export function filetypeFor(language: string): string | undefined {
  const name = language.trim().toLowerCase()
  if (!name) return undefined
  return ALIASES[name] ?? name
}
