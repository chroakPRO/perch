// ChatGPT's interactive widgets arrive in a reply as a small template language:
//   {@body const phases=[{name:"A",tasks:["x"]}]}
//   <card><title>…</title>{#each phases as phase}<checkbox>{task}</checkbox>{/each}</card>
// plus <Cite refs={…}/> citations. Layout widgets (cards, rows, boxes, grids)
// become a resolved tree in a ```chatgpt-widget fence, which the view draws as
// boxes; everything else renders as static markdown.
//
// Model output is never executed: only literal data ({@body const x = literal})
// and dotted paths are evaluated. A line whose expression cannot be resolved
// statically (e.g. {Math.round(done/total*100)}) is left out.

const TAGS = new Set([
  "card", "box", "row", "column", "stack", "grid", "grid-item", "title", "caption", "text", "badge",
  "checkbox", "divider", "spacer", "icon", "button", "image", "progress", "link", "list", "list-item",
  "cite", "svg", "asyncimage", "label", "segmented-control", "select", "tabs",
])
const ICONS: Record<string, string> = {
  "arrow-down": "↓", "arrow-up": "↑", "arrow-left": "←", "arrow-right": "→", "arrow-down-up": "↕",
  "arrow-up-down": "↕", "check": "✓", "x": "✗", "warning": "⚠", "info": "ℹ",
  "shield-check": "✓", "circle-check": "✓", "x-circle": "✗", "alert-triangle": "⚠", "refresh-cw": "↻",
  // A disk only shows as a glyph when its box has nothing else to say.
  "hard-drive": "▮",
}
const UNRESOLVED = Symbol("unresolved")

type Node =
  | { kind: "text"; value: string }
  | { kind: "expr"; source: string }
  | { kind: "tag"; name: string; attrs: Record<string, string | true>; children: Node[] }
  | { kind: "each"; source: string; item: string; index?: string; children: Node[] }
  | { kind: "if"; source: string; then: Node[]; else: Node[] }

type Scope = Record<string, unknown>

/** Replace widget templates in prose (never inside code fences) with markdown. */
export function renderWidgets(input: string): string {
  // ChatGPT's <CodeBlock> is a fenced block; convert it first so its body is code, never widget markup.
  input = input.replace(/<CodeBlock\b([^>]*)>\n?([^]*?)\n?<\/CodeBlock>/g, (_match, attributes: string, body: string) => {
    const language = /\blanguage\s*=\s*["']([\w+#.-]*)["']/.exec(attributes)?.[1] ?? ""
    const fence = body.includes("```") ? "~~~~" : "```"
    return `${fence}${language}\n${body}\n${fence}`
  })
  if (!/<(card|box|row|grid|checkbox|badge|caption|title|Cite|svg|AsyncImage|WritingBlock)\b|\{[#@]/i.test(input)) return input
  const parts = input.split(/(^[ \t]*(?:```|~~~)[^\n]*\n[^]*?^[ \t]*(?:```|~~~)[ \t]*$)/m)
  return parts.map((part, index) => (index % 2 ? part : renderProse(part))).join("")
}

function renderProse(text: string): string {
  const scope: Scope = {}
  // A drafted text (a message to send, say) becomes its own copyable block; inline code stays.
  text = text.replace(/`[^`\n]*`|<WritingBlock\b[^>]*>([^]*?)<\/WritingBlock>/g, (match, body?: string) =>
    body === undefined ? match : "```" + DRAFT_FENCE + "\n" + body.trim().replace(/^[ \t]*(```|~~~)/gm, "\u200b$1") + "\n```")
  // Data declarations: keep literals, drop everything else.
  text = text.replace(/^[ \t]*\{@body\s+([^\n]*)\}[ \t]*\n?/gm, (_match, body: string) => {
    keepLiteral(body.trim(), scope)
    return ""
  })
  const nodes = parse(text)
  return renderBlocks(nodes, scope).replace(/\n{3,}/g, "\n\n")
}

function keepLiteral(statement: string, scope: Scope) {
  const state = /^const\s*\[\s*([A-Za-z_$][\w$]*)\s*,[^\]]*\]\s*=\s*[\w$.]*useState\((.*)\)\s*;?$/.exec(statement)
  if (state) {
    const value = literal(state[2]!.trim() || "undefined")
    if (value !== UNRESOLVED) scope[state[1]!] = value
    return
  }
  const plain = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^]*?);?$/.exec(statement)
  if (!plain) return
  const value = literal(plain[2]!.trim())
  if (value !== UNRESOLVED) scope[plain[1]!] = value
}

// ---------- parsing ----------

function parse(text: string): Node[] {
  const root: Node[] = []
  const stack: { node: Node | null; children: Node[] }[] = [{ node: null, children: root }]
  const top = () => stack[stack.length - 1]!
  let index = 0
  let plain = ""
  const flush = () => {
    if (plain) top().children.push({ kind: "text", value: plain })
    plain = ""
  }
  const insideWidget = () => stack.length > 1

  while (index < text.length) {
    const rest = text.slice(index)
    const char = text[index]!
    if (char === "`" && !insideWidget()) {
      // Inline code stays as written.
      const end = text.indexOf("`", index + 1)
      if (end > index) { plain += text.slice(index, end + 1); index = end + 1; continue }
    }
    if (char === "<") {
      const close = /^<\/([A-Za-z][\w-]*)\s*>/.exec(rest)
      if (close && TAGS.has(close[1]!.toLowerCase())) {
        flush()
        const name = close[1]!.toLowerCase()
        const at = findOpen(stack, (node) => node.kind === "tag" && node.name === name)
        if (at > 0) stack.length = at
        index += close[0].length
        continue
      }
      const open = /^<([A-Za-z][\w-]*)/.exec(rest)
      if (open && TAGS.has(open[1]!.toLowerCase())) {
        const end = tagEnd(text, index + open[0].length)
        // A lone "<box>" in prose is text, not a widget.
        const closed = end && (end.selfClosing || new RegExp(`</${open[1]}\\s*>`, "i").test(text.slice(end.next)))
        if (end && closed) {
          flush()
          const node: Node = { kind: "tag", name: open[1]!.toLowerCase(), attrs: attributes(text.slice(index + open[0].length, end.attrsEnd)), children: [] }
          top().children.push(node)
          if (!end.selfClosing) stack.push({ node, children: node.children })
          index = end.next
          continue
        }
      }
    }
    if (char === "{") {
      const end = braceEnd(text, index)
      if (end > index) {
        const inner = text.slice(index + 1, end).trim()
        const block = /^#(each|if)\s+([^]*)$/.exec(inner)
        if (block) {
          flush()
          let node: Node
          if (block[1] === "each") {
            const each = /^([^]*?)\s+as\s+([A-Za-z_$][\w$]*)\s*(?:,\s*([A-Za-z_$][\w$]*))?\s*(?:\([^)]*\))?$/.exec(block[2]!)
            node = { kind: "each", source: each?.[1] ?? block[2]!, item: each?.[2] ?? "item", index: each?.[3], children: [] }
            top().children.push(node)
            stack.push({ node, children: node.children })
          } else {
            node = { kind: "if", source: block[2]!, then: [], else: [] }
            top().children.push(node)
            stack.push({ node, children: node.then })
          }
          index = end + 1
          continue
        }
        if (/^:else\b/.test(inner)) {
          flush()
          const current = top()
          if (current.node?.kind === "if") current.children = current.node.else
          index = end + 1
          continue
        }
        const closing = /^\/(each|if)$/.exec(inner)
        if (closing) {
          flush()
          const at = findOpen(stack, (node) => node.kind === closing[1])
          if (at > 0) stack.length = at
          index = end + 1
          continue
        }
        if (insideWidget() && inner && !inner.startsWith("@")) {
          flush()
          top().children.push({ kind: "expr", source: inner })
          index = end + 1
          continue
        }
      }
    }
    plain += char
    index++
  }
  flush()
  return root
}

function findOpen(stack: { node: Node | null }[], match: (node: Node) => boolean): number {
  for (let i = stack.length - 1; i > 0; i--) if (stack[i]!.node && match(stack[i]!.node!)) return i
  return -1
}

/** End of a tag's attributes, skipping quoted strings and {…} values (which may contain ">"). */
function tagEnd(text: string, from: number): { attrsEnd: number; next: number; selfClosing: boolean } | null {
  let depth = 0
  let quote = ""
  for (let i = from; i < text.length; i++) {
    const char = text[i]!
    if (quote) { if (char === "\\") i++; else if (char === quote) quote = ""; continue }
    if (char === '"' || char === "'" || char === "`") { quote = char; continue }
    if (char === "{") depth++
    else if (char === "}") depth--
    else if (depth === 0 && char === ">") {
      const selfClosing = text[i - 1] === "/"
      return { attrsEnd: selfClosing ? i - 1 : i, next: i + 1, selfClosing }
    } else if (depth === 0 && char === "\n" && text[i + 1] === "\n") return null
  }
  return null
}

function braceEnd(text: string, from: number): number {
  let depth = 0
  let quote = ""
  for (let i = from; i < text.length; i++) {
    const char = text[i]!
    if (quote) { if (char === "\\") i++; else if (char === quote) quote = ""; continue }
    if (char === '"' || char === "'" || char === "`") { quote = char; continue }
    if (char === "{") depth++
    else if (char === "}" && --depth === 0) return i
  }
  return -1
}

function attributes(source: string): Record<string, string | true> {
  const result: Record<string, string | true> = {}
  const pattern = /([A-Za-z_:][\w:.-]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|\{))?/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source))) {
    const name = match[1]!
    if (match[2] === "{") {
      const start = match.index + match[0].length - 1
      const end = braceEnd(source, start)
      result[name] = end > start ? `{${source.slice(start + 1, end)}}` : ""
      pattern.lastIndex = end > start ? end + 1 : source.length
    } else {
      result[name] = match[3] ?? match[4] ?? true
    }
  }
  return result
}

// ---------- rendering ----------

// A rendered line, tagged so containers can lay them out compactly:
// labels head a group, items and checks become one tight list.
type Line = { kind: "para" | "label" | "caption" | "item" | "check" | "rule" | "arrow"; text: string }
type Piece = { inline: string; caption?: boolean } | { lines: Line[] } | null

/** A widget with its data filled in: what the view draws. */
export type Widget =
  | { tag: string; attrs: Record<string, unknown>; children: Widget[] }
  | { text: string }

export const WIDGET_FENCE = "chatgpt-widget"
export const DRAFT_FENCE = "chatgpt-draft"
const LAYOUT = new Set(["card", "box", "row", "column", "stack", "grid", "grid-item", "list", "list-item"])

/** Fill in loops, conditions and expressions; text splits into its lines. */
export function resolveWidget(nodes: Node[], scope: Scope): Widget[] {
  const out: Widget[] = []
  let run = ""
  const end = () => {
    for (const line of run.split("\n")) {
      const text = line.replace(/\s+/g, " ").trim()
      // A line with an expression that could not be resolved is left out.
      if (text && !text.includes("\u0000")) out.push({ text })
    }
    run = ""
  }
  for (const node of nodes) {
    if (node.kind === "text") { run += node.value; continue }
    if (node.kind === "expr") {
      const value = evaluate(node.source, scope)
      run += value === UNRESOLVED || value == null || typeof value === "object" ? "\u0000" : String(value)
      continue
    }
    end()
    if (node.kind === "each") {
      const list = evaluate(node.source, scope)
      if (!Array.isArray(list)) continue
      list.forEach((item, index) => {
        const inner: Scope = { ...scope, [node.item]: item }
        if (node.index) inner[node.index] = index
        out.push(...resolveWidget(node.children, inner))
      })
    } else if (node.kind === "if") {
      const value = evaluate(node.source, scope)
      out.push(...resolveWidget(value === UNRESOLVED || value ? node.then : node.else, scope))
    } else {
      const attrs: Record<string, unknown> = {}
      for (const [key, raw] of Object.entries(node.attrs)) {
        const value = typeof raw === "string" && raw.startsWith("{") ? evaluate(raw.slice(1, -1), scope) : raw
        if (value !== UNRESOLVED) attrs[key] = value
      }
      out.push({ tag: node.name, attrs, children: resolveWidget(node.children, scope) })
    }
  }
  end()
  return out
}

/** Widget blocks as their text, one line each: for copying and searching an answer. */
export function widgetsAsText(markdown: string): string {
  markdown = markdown.replace(new RegExp("```" + DRAFT_FENCE + "\\n([^]*?)\\n```", "g"), (_block, body: string) => body.replace(/\u200b(```|~~~)/g, "$1"))
  return markdown.replace(new RegExp("```" + WIDGET_FENCE + "\\n(.*)\\n```", "g"), (_block, json: string) => {
    const lines: string[] = []
    const walk = (nodes: Widget[]) => {
      for (const node of nodes) {
        if ("text" in node) lines.push(node.text.replace(/\*\*|`/g, ""))
        else if (!["cite", "spacer", "image", "asyncimage", "svg", "progress", "icon"].includes(node.tag)) walk(node.children)
      }
    }
    try { walk(JSON.parse(json)) } catch { /* still streaming */ }
    return lines.join("\n")
  })
}

function renderBlocks(nodes: Node[], scope: Scope): string {
  let out = ""
  for (const node of nodes) {
    if (node.kind === "text") { out += node.value; continue }
    if (node.kind === "tag" && LAYOUT.has(node.name)) {
      const tree = JSON.stringify(resolveWidget([node], scope))
      out += (out && !out.endsWith("\n\n") ? (out.endsWith("\n") ? "\n" : "\n\n") : "") + "```" + WIDGET_FENCE + "\n" + tree + "\n```\n\n"
      continue
    }
    const piece = renderNode(node, scope)
    if (!piece) continue
    if ("inline" in piece) { out += piece.inline; continue }
    const text = layout(piece.lines)
    if (!text) continue
    out += (out.length && !out.endsWith("\n\n") ? (out.endsWith("\n") ? "\n" : "\n\n") : "") + text + "\n\n"
  }
  return out
}

/** Lines to markdown: list lines stay together, everything else is a paragraph. */
function layout(input: Line[]): string {
  const lines = tidy(input)
  let out = ""
  let previous: Line | undefined
  for (const line of lines) {
    if (line.kind === "rule") { previous = undefined; continue }
    // A flow arrow sits under the step before it: "- step  \n  ↓".
    if (line.kind === "arrow") {
      if (!out || previous?.kind === "arrow") continue
      out += `  \n${previous?.kind === "item" || previous?.kind === "check" ? "  " : ""}${line.text}`
      previous = line
      continue
    }
    // An italic caption right after a list item explains it: hang it underneath.
    if (line.kind === "para" && /^\*[^*].*\*$/.test(line.text) && (previous?.kind === "item" || previous?.kind === "check")) {
      out += `  \n  ${line.text}`
      previous = { kind: "caption", text: line.text }
      continue
    }
    if (previous?.kind === "arrow") {
      const step = line.kind === "item" ? `- ${line.text}` : line.kind === "check" ? `- [ ] ${line.text}` : line.kind === "label" ? `**${line.text}**` : line.text
      out += (line.kind === "item" || line.kind === "check" ? "\n" : "  \n") + step
      previous = line
      continue
    }
    const list = line.kind === "item" || line.kind === "check"
    const text = line.kind === "item" ? `- ${line.text}` : line.kind === "check" ? `- [ ] ${line.text}` : line.kind === "label" ? `**${line.text}**` : line.text
    const tight = list && (previous?.kind === "item" || previous?.kind === "check" || previous?.kind === "label" ||
      (previous?.kind === "para" && /^\*\*[^*]+\*\*( · \*[^*]+\*)?$/.test(previous.text)))
    out += out ? (tight ? "\n" : "\n\n") : ""
    out += text
    previous = line
  }
  return out
}

/** Captions become group labels or merge into the bold line they introduce. */
function tidy(lines: Line[]): Line[] {
  const result: Line[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const next = lines[i + 1]
    if (line.kind === "caption" && next) {
      const bold = /^\*\*([^*]+)\*\*$/.exec(next.text)
      // "*22:15*" then "**Pre-flight**" -> "**Pre-flight** · *22:15*"
      if (next.kind === "para" && bold) { result.push({ kind: "para", text: `${next.text} · ${line.text}` }); i++; continue }
      if (next.kind === "item" || next.kind === "check") { result.push({ kind: "label", text: line.text.replace(/^\*(.*)\*$/, "$1") }); continue }
    }
    result.push(line.kind === "caption" ? { kind: "para", text: line.text } : line)
  }
  return result
}

function renderNode(node: Node, scope: Scope): Piece {
  switch (node.kind) {
    case "text": {
      const value = node.value.replace(/\s+/g, " ").trim()
      return value ? { inline: value } : null
    }
    case "expr": {
      const value = evaluate(node.source, scope)
      if (value === UNRESOLVED || value == null || typeof value === "object") return { inline: "\u0000" }
      return { inline: String(value) }
    }
    case "each": {
      const list = evaluate(node.source, scope)
      if (!Array.isArray(list)) return null
      const lines: Line[] = []
      list.forEach((item, index) => {
        const inner: Scope = { ...scope, [node.item]: item }
        if (node.index) inner[node.index] = index
        lines.push(...blockLines(node.children, inner))
      })
      return { lines }
    }
    case "if": {
      const value = evaluate(node.source, scope)
      const lines = blockLines(value === UNRESOLVED || value ? node.then : node.else, scope)
      return lines.length === 1 && lines[0]!.kind !== "check" ? { inline: lines[0]!.text, caption: lines[0]!.kind === "caption" } : { lines }
    }
    case "tag":
      return renderTag(node, scope)
  }
}

function renderTag(node: Extract<Node, { kind: "tag" }>, scope: Scope): Piece {
  const text = () => inlineText(node.children, scope)
  switch (node.name) {
    // svg: inline diagrams (connector lines, arrows) a terminal cannot draw.
    case "cite": case "spacer": case "image": case "progress": case "svg": case "asyncimage": return null
    case "divider": return { lines: [{ kind: "rule", text: "" }] }
    case "icon": {
      // name="x", or an expression such as name={i===0?"x":"hard-drive"}
      const raw = node.attrs.name
      const value = typeof raw === "string" && raw.startsWith("{") ? evaluate(raw.slice(1, -1), scope) : raw
      const name = typeof value === "string" ? value : ""
      return ICONS[name] ? { inline: ICONS[name]! } : null
    }
    // Interactive controls cannot run here; show what they offer.
    case "label": { const value = text(); return value ? { lines: [{ kind: "label", text: value }] } : null }
    case "segmented-control": case "select": case "tabs": {
      const raw = node.attrs.options
      const options = typeof raw === "string" && raw.startsWith("{") ? evaluate(raw.slice(1, -1), scope) : UNRESOLVED
      if (!Array.isArray(options)) return null
      const labels = options.map((option) => typeof option === "object" && option ? (option as { label?: unknown }).label : option)
        .filter((label): label is string | number => typeof label === "string" || typeof label === "number")
      return labels.length ? { lines: [{ kind: "item", text: labels.join(" · ") }] } : null
    }
    case "title": { const value = text(); return value ? { lines: [{ kind: "label", text: value }] } : null }
    case "caption": { const value = text(); return value ? { inline: `*${value}*`, caption: true } : null }
    case "badge": { const value = text(); return value ? { inline: `\`${value}\`` } : null }
    case "text": case "link": { const value = text(); return value ? { inline: value } : null }
    case "button": { const value = text(); return value ? { inline: `[${value}]` } : null }
    case "checkbox": {
      const value = text()
      return value ? { lines: [{ kind: "check", text: value }] } : null
    }
    case "row": case "box": case "grid-item": case "list-item": {
      // A box of short facts is one list item: "**ServerA** · Primary · SQL 2025".
      // A title inside a box (its big number, say) is one more bold fact.
      const lines = blockLines(node.children, scope).map((line): Line =>
        node.name === "box" && line.kind === "label" ? { kind: "para", text: `**${line.text}**` } : line)
      if (lines.length && lines.every((line) => line.kind === "para" || line.kind === "caption" || line.kind === "item")) {
        // A disk glyph next to the disk's own label is noise: "▮ 1" is just "1".
        let parts = lines.map((line) => line.text === "▮" ? line.text
          : line.text.replace(/▮\s*/gu, "").replace(/^([✗✓⚠↻])(?=\S)/u, "$1 ").trim()).filter(Boolean)
        if (node.name === "box" && parts.length > 1) parts = parts.filter((part) => part !== "▮")
        // A row of bare glyphs reads as a picture: "✗ ▮ ▮ ▮".
        if (node.name === "row" && parts.length > 1 && parts.every((part) => /^[▮✗✓⚠↻]$/u.test(part))) {
          return { lines: [{ kind: "item", text: parts.join(" ") }] }
        }
        const joined = parts.reduce((all, part) => (!all ? part : /^[↓↑←→↕✓✗⚠ℹ↻▮]$/u.test(all) ? `${all} ${part}` : `${all} · ${part}`), "")
        // A row holding only an arrow links the steps of a flow.
        if (/^[↓↑←→↕]$/.test(joined)) return { lines: [{ kind: "arrow", text: joined }] }
        // Boxes side by side stay one line each unless they are short labels ("1 · 2 · 3").
        if (node.name === "row" && lines.length > 1 && lines.every((line) => line.kind === "item") && lines.some((line) => line.text.length > 12)) {
          return { lines }
        }
        return { lines: [{ kind: "item", text: joined }] }
      }
      return lines.length ? { lines } : null
    }
    default:
      return { lines: blockLines(node.children, scope) }
  }
}

/** Children as lines; inline runs between blocks join into one line. */
function blockLines(nodes: Node[], scope: Scope): Line[] {
  const lines: Line[] = []
  let run = ""
  let captionOnly = true
  const end = () => {
    const text = run.replace(/\s+/g, " ").trim()
    if (text && !text.includes("\u0000")) lines.push({ kind: captionOnly ? "caption" : "para", text })
    run = ""
    captionOnly = true
  }
  for (const node of nodes) {
    if (node.kind === "text") {
      node.value.split("\n").forEach((part, i) => {
        if (i > 0) end()
        if (part.trim()) captionOnly = false
        run += part
      })
      continue
    }
    const piece = renderNode(node, scope)
    if (!piece) continue
    if ("inline" in piece) {
      if (!piece.caption && piece.inline.trim()) captionOnly = false
      run += piece.inline
      continue
    }
    end()
    lines.push(...piece.lines.filter((line) => !line.text.includes("\u0000")))
  }
  end()
  return lines
}

function inlineText(nodes: Node[], scope: Scope): string {
  return blockLines(nodes, scope).map((line) => line.text).join(" ").trim()
}

// ---------- evaluation (no code execution) ----------

function evaluate(source: string, scope: Scope): unknown {
  const text = source.trim()
  const ternary = splitTernary(text)
  if (ternary) {
    const condition = evaluate(ternary[0], scope)
    return condition === UNRESOLVED ? UNRESOLVED : evaluate(condition ? ternary[1] : ternary[2], scope)
  }
  const compare = /^([^=!]+?)\s*(===|!==|==|!=)\s*([^=]+)$/.exec(text)
  if (compare) {
    const left = evaluate(compare[1]!, scope)
    const right = evaluate(compare[3]!, scope)
    if (left === UNRESOLVED || right === UNRESOLVED) return UNRESOLVED
    return compare[2]!.startsWith("=") ? left === right : left !== right
  }
  // Array.from({length:N}): N placeholders for {#each ... as _, i}
  const repeat = /^Array\.from\(\s*\{\s*length\s*:\s*(.+?)\s*\}\s*\)$/.exec(text)
  if (repeat) {
    const count = evaluate(repeat[1]!, scope)
    return typeof count === "number" && count >= 0 && count <= 1000 ? Array.from({ length: count }, () => null) : UNRESOLVED
  }
  const sum = /^(.+?)\s*([+-])\s*([\w$.]+)$/.exec(text)
  if (sum) {
    const left = evaluate(sum[1]!, scope)
    const right = evaluate(sum[3]!, scope)
    if (typeof left === "number" && typeof right === "number") return sum[2] === "+" ? left + right : left - right
  }
  if (text.startsWith("!") && !text.startsWith("!=")) {
    const value = evaluate(text.slice(1), scope)
    return value === UNRESOLVED ? UNRESOLVED : !value
  }
  const value = literal(text)
  if (value !== UNRESOLVED) return value
  const path = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[\d+\])*$/.exec(text)
  if (!path) return UNRESOLVED
  const keys = text.match(/[A-Za-z_$][\w$]*|\d+/g)!
  if (!(keys[0]! in scope)) return UNRESOLVED
  let current: unknown = scope
  for (const key of keys) {
    if (current == null || typeof current !== "object") return UNRESOLVED
    if (key === "length" && Array.isArray(current)) { current = current.length; continue }
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

/** "a ? b : c" split at its top level (outside quotes and brackets), or null. */
function splitTernary(text: string): [string, string, string] | null {
  let depth = 0, quote = "", question = -1, nested = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue }
    if (c === '"' || c === "'" || c === "`") quote = c
    else if ("([{".includes(c)) depth++
    else if (")]}".includes(c)) depth--
    else if (depth === 0 && c === "?" && text[i + 1] !== "." && text[i + 1] !== "?") {
      if (question < 0) question = i; else nested++
    } else if (depth === 0 && c === ":" && question >= 0) {
      if (nested) nested--
      else return [text.slice(0, question), text.slice(question + 1, i), text.slice(i + 1)]
    }
  }
  return null
}

/** JS literal (objects with bare keys, arrays, strings, numbers, booleans, null). */
export function literal(source: string): unknown {
  let index = 0
  const fail = () => { throw UNRESOLVED }
  const space = () => { while (index < source.length && /\s/.test(source[index]!)) index++ }
  const value = (): unknown => {
    space()
    const char = source[index]
    if (char === "[") {
      index++
      const items: unknown[] = []
      space()
      while (source[index] !== "]") {
        items.push(value())
        space()
        if (source[index] === ",") { index++; space() } else if (source[index] !== "]") fail()
      }
      index++
      return items
    }
    if (char === "{") {
      index++
      const object: Record<string, unknown> = {}
      space()
      while (source[index] !== "}") {
        space()
        let key: string
        if (source[index] === '"' || source[index] === "'") key = string()
        else {
          const match = /^[A-Za-z_$][\w$]*/.exec(source.slice(index))
          if (!match) fail()
          key = match![0]
          index += key.length
        }
        space()
        if (source[index] !== ":") fail()
        index++
        object[key] = value()
        space()
        if (source[index] === ",") { index++; space() } else if (source[index] !== "}") fail()
      }
      index++
      return object
    }
    if (char === '"' || char === "'" || char === "`") return string()
    const match = /^(-?\d+(?:\.\d+)?|true|false|null|undefined)/.exec(source.slice(index))
    if (!match) fail()
    index += match![0].length
    const word = match![0]
    return word === "true" ? true : word === "false" ? false : word === "null" ? null : word === "undefined" ? undefined : Number(word)
  }
  const string = (): string => {
    const quote = source[index++]!
    let result = ""
    while (index < source.length && source[index] !== quote) {
      if (source[index] === "\\") { result += source[index + 1] ?? ""; index += 2; continue }
      if (quote === "`" && source.startsWith("${", index)) fail()
      result += source[index++]
    }
    if (source[index] !== quote) fail()
    index++
    return result
  }
  try {
    const result = value()
    space()
    return index === source.length ? result : UNRESOLVED
  } catch {
    return UNRESOLVED
  }
}
