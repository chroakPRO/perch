import { existsSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute } from "node:path"
import { renderWidgets } from "./widgets"

// Port of chatgpt_tui.render_chatgpt_annotations: turn ChatGPT web's
// private-use annotations into plain markdown for the terminal.

const ANNOTATION = /([^]+)(?:(.*?))?/g
const FILE_CITATION = /[ \t]*\[F\d+:L\d+(?:[ \t]*[-–—][ \t]*L?\d+)?\]/g
const WRITING_DIRECTIVE = /^[]?\s*:::writing\{([^}\n]*)\}\s*$/m
const HIDDEN = "\u0000"

export function cleanAnnotations(input: string): string {
  let text = renderWidgets(input)
  const writing = WRITING_DIRECTIVE.exec(text)
  if (writing) {
    const title = /\btitle="([^"]+)"/.exec(writing[1] ?? "")?.[1] ?? "Document"
    text = text.replace(WRITING_DIRECTIVE, `**${title}**`)
    text = text.replace(/^\s*:::\s*$/gm, "")
  }
  let rendered = text.replace(ANNOTATION, (_match, kind: string) => {
    const name = kind.toLowerCase()
    return name === "filecite" || name === "cite" ? HIDDEN : ""
  })
  rendered = rendered.replace(/[ \t]*\u0000[ \t]*/g, (match, offset: number, whole: string) => {
    const left = offset ? whole[offset - 1] : "\n"
    const end = offset + match.length
    const right = end < whole.length ? whole[end] : "\n"
    return left !== "\n" && right !== "\n" ? " " : ""
  })
  rendered = rendered.replace(FILE_CITATION, "")
  if (/^\s*\\`\\`\\`/m.test(rendered)) {
    rendered = rendered.replace(/\\([`*_{}\[\]()#+.!>|~-])/g, "$1")
  }
  rendered = rendered.replace(/[^]*$/, "")
  rendered = rendered.replace(/[]/g, "")
  rendered = rendered.replace(/[ \t]+([,.;:!?])/g, "$1")
  return rendered
}

export function truncate(text: string, width: number): string {
  if (width <= 1) return text.slice(0, Math.max(0, width))
  return text.length > width ? text.slice(0, width - 1) + "…" : text
}

export function relativeTime(value: number | string | undefined, now = Date.now()): string {
  if (value == null) return ""
  const time = typeof value === "number" ? value * 1000 : Date.parse(value)
  if (!Number.isFinite(time)) return ""
  const minutes = Math.round((now - time) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

// A whitespace-separated token, quoted or with backslash-escaped spaces, as
// terminals paste file paths (Rex pastes a clipboard image as its temp file).
const PATH_TOKEN = /'([^'\n]+)'|"([^"\n]+)"|((?:\\.|[^\s'"])+)/g
// Files ChatGPT accepts as uploads: images, documents, data and code.
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i
const ATTACHABLE = new RegExp("\\.(" + [
  "png", "jpe?g", "gif", "webp", "heic",
  "pdf", "docx?", "rtf", "odt", "pptx?", "xlsx?", "csv", "tsv", "epub",
  "txt", "md", "log", "json", "jsonl", "ya?ml", "toml", "xml", "html?", "css", "ini", "conf", "cfg", "env",
  "py", "ipynb", "js", "mjs", "cjs", "ts", "tsx", "jsx", "sh", "bash", "zsh", "ps1", "psm1", "bat", "cmd",
  "sql", "c", "h", "cc", "cpp", "hpp", "cs", "java", "kt", "go", "rs", "rb", "php", "swift", "lua", "r", "scala", "dart",
  "zip",
].join("|") + ")$", "i")

function isFile(path: string): boolean {
  try { return existsSync(path) && statSync(path).isFile() } catch { return false }
}

// Replace each attachable file path in `text` with what `replace` returns.
function mapAttachments(text: string, replace: (path: string) => string, exists: (path: string) => boolean): string {
  return text.replace(PATH_TOKEN, (token, single?: string, double?: string, bare?: string) => {
    let path = single ?? double ?? bare!.replace(/\\(.)/g, "$1")
    if (path.startsWith("~/")) path = homedir() + path.slice(1)
    if (!isAbsolute(path) || !ATTACHABLE.test(path) || !exists(path)) return token
    return replace(path)
  })
}

/** Swap pasted file paths for short tags such as [Image #1]; `tag` names each one. */
export function tagAttachments(text: string, tag: (path: string) => string, exists = isFile): { text: string; tags: [string, string][] } {
  const tags: [string, string][] = []
  const tagged = mapAttachments(text, (path) => {
    const name = tag(path)
    tags.push([name, path])
    return name
  }, exists)
  return { text: tagged, tags }
}

/** Take pasted image file paths out of a prompt so they can be attached. */
export function extractImages(text: string, exists = isFile): { prompt: string; files: string[] } {
  const files: string[] = []
  const rest = mapAttachments(text, (path) => {
    if (!files.includes(path)) files.push(path)
    return "\u0000"
  }, exists)
  if (!files.length) return { prompt: text, files }
  // A removed path takes its spacing with it; between words it leaves one space.
  const prompt = rest.replace(/[ \t]*\u0000[ \t]*(?=\n|$)/g, "").replace(/(^|\n)[ \t]*\u0000[ \t]*/g, "$1")
    .replace(/[ \t]*\u0000[ \t]*/g, " ").trim()
  return { prompt, files }
}
