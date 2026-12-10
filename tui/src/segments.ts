export type Segment =
  | { kind: "prose"; text: string }
  | { kind: "code"; language: string; code: string; open: boolean }

const OPEN = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/

/** Split markdown into prose and fenced code blocks. An unclosed fence at the end
 * (still streaming) becomes an open code segment. */
export function splitMarkdown(text: string): Segment[] {
  const segments: Segment[] = []
  let prose: string[] = []
  let fence: { mark: string; language: string; lines: string[] } | null = null
  const flushProse = () => {
    const joined = prose.join("\n").trim()
    if (joined) segments.push({ kind: "prose", text: joined })
    prose = []
  }
  for (const line of text.split("\n")) {
    if (fence) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/)
      if (close && close[1]![0] === fence.mark[0] && close[1]!.length >= fence.mark.length) {
        segments.push({ kind: "code", language: fence.language, code: fence.lines.join("\n"), open: false })
        fence = null
      } else {
        fence.lines.push(line)
      }
      continue
    }
    const open = line.match(OPEN)
    if (open) {
      flushProse()
      fence = { mark: open[1]!, language: open[2] ?? "", lines: [] }
    } else {
      prose.push(line)
    }
  }
  if (fence) segments.push({ kind: "code", language: fence.language, code: fence.lines.join("\n"), open: true })
  flushProse()
  return segments
}
