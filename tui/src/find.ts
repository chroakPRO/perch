// In-app find: the transcript lives in the app's own scroll area, so the
// terminal's find only sees the visible rows.

export interface Match {
  message: number
  /** Offset in the message's display text. */
  start: number
  /** Line of the match within the message text (for scrolling). */
  line: number
}

export function findMatches(texts: string[], query: string): Match[] {
  const needle = query.toLowerCase()
  if (!needle) return []
  const matches: Match[] = []
  texts.forEach((text, message) => {
    const haystack = text.toLowerCase()
    let start = haystack.indexOf(needle)
    while (start >= 0) {
      matches.push({ message, start, line: countLines(text, start) })
      start = haystack.indexOf(needle, start + needle.length)
    }
  })
  return matches
}

function countLines(text: string, end: number): number {
  let lines = 0
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) lines++
  return lines
}

/** [start, end) ranges of the query in text, case-insensitive. */
export function matchRanges(text: string, query: string): [number, number][] {
  const needle = query.toLowerCase()
  if (!needle) return []
  const haystack = text.toLowerCase()
  const ranges: [number, number][] = []
  let start = haystack.indexOf(needle)
  while (start >= 0) {
    ranges.push([start, start + needle.length])
    start = haystack.indexOf(needle, start + needle.length)
  }
  return ranges
}

/** Split styled spans so every occurrence of the query gets the match style. */
export function highlightSpans<T extends { text: string }>(
  spans: T[],
  query: string,
  mark: (span: T) => T,
): T[] {
  if (!query) return spans
  // Search the joined text so matches across span boundaries are found.
  const joined = spans.map((span) => span.text).join("")
  const ranges = matchRanges(joined, query)
  if (!ranges.length) return spans
  const result: T[] = []
  let offset = 0
  for (const span of spans) {
    const end = offset + span.text.length
    let cursor = offset
    for (const [start, stop] of ranges) {
      if (stop <= cursor || start >= end) continue
      const from = Math.max(start, cursor)
      const to = Math.min(stop, end)
      if (from > cursor) result.push({ ...span, text: span.text.slice(cursor - offset, from - offset) })
      result.push(mark({ ...span, text: span.text.slice(from - offset, to - offset) }))
      cursor = to
    }
    if (cursor < end) result.push({ ...span, text: span.text.slice(cursor - offset) })
    offset = end
  }
  return result
}
