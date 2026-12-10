import { SyntaxStyle, type CliRenderer } from "@opentui/core"

// Ported from OpenCode's default theme (v2 "opencode", dark), MIT License,
// Copyright (c) 2025 opencode. See THIRD_PARTY_NOTICES.md.
export const color = {
  // text
  text: "#ffffff",
  muted: "#808080",
  faint: "#505050",
  // surfaces
  background: "#000000", // ChatGPT web's black
  raised: "#141414",
  raisedHigh: "#202020",
  raisedMax: "#303030",
  promptBg: "#101010",
  border: "#484848",
  // interactive (blue): agent color, focused row, current marker
  agent: "#7699fe",
  focusedBg: "#23344b",
  category: "#93a2b7",
  // feedback
  danger: "#ef6c6c",
  success: "#9ee77a",
  warning: "#f5a742",
  info: "#7699fe",
  // markdown
  md: {
    text: "#eeeeee",
    heading: "#9d7cd8",
    link: "#fab283",
    linkText: "#56b6c2",
    code: "#7fd88f",
    quote: "#e5c07b",
    emphasis: "#e5c07b",
    strong: "#f5a742",
    listItem: "#fab283",
    codeBlock: "#eeeeee",
    rule: "#808080",
  },
  // kept names used by code blocks and find
  codeBg: "#141414",
}

/** OpenCode's split border: a heavy bar on one side only. */
export const EMPTY_BORDER = {
  topLeft: "", topRight: "", bottomLeft: "", bottomRight: "",
  horizontal: " ", vertical: "",
  topT: "", bottomT: "", leftT: "", rightT: "", cross: "",
}
export const SPLIT = { ...EMPTY_BORDER, vertical: "┃" }

export function syntaxStyle(renderer: CliRenderer): SyntaxStyle {
  const md = color.md
  return SyntaxStyle.fromStyles({
    default: { fg: md.text },
    conceal: { fg: color.faint },
    "markup.heading": { fg: md.heading, bold: true },
    "markup.heading.1": { fg: md.heading, bold: true },
    "markup.heading.2": { fg: md.heading, bold: true },
    "markup.heading.3": { fg: md.heading, bold: true },
    "markup.strong": { fg: md.strong, bold: true },
    "markup.bold": { fg: md.strong, bold: true },
    "markup.italic": { fg: md.emphasis, italic: true },
    "markup.strikethrough": { fg: color.muted },
    "markup.list": { fg: md.listItem },
    "markup.quote": { fg: md.quote, italic: true },
    "markup.raw": { fg: md.code },
    "markup.raw.block": { fg: md.codeBlock },
    "markup.link": { fg: md.link, underline: true },
    "markup.link.url": { fg: md.link, underline: true },
    "markup.link.label": { fg: md.linkText },
    keyword: { fg: "#9d7cd8" },
    "keyword.function": { fg: "#9d7cd8" },
    string: { fg: "#7fd88f" },
    comment: { fg: "#808080", italic: true },
    number: { fg: "#f5a742" },
    constant: { fg: "#f5a742" },
    "constant.builtin": { fg: "#f5a742" },
    boolean: { fg: "#f5a742" },
    function: { fg: "#fab283" },
    "function.call": { fg: "#fab283" },
    "function.method": { fg: "#fab283" },
    type: { fg: "#e5c07b" },
    "type.builtin": { fg: "#e5c07b" },
    variable: { fg: "#e06c75" },
    "variable.parameter": { fg: "#e06c75" },
    property: { fg: "#e06c75" },
    operator: { fg: "#56b6c2" },
    punctuation: { fg: "#eeeeee" },
    "punctuation.bracket": { fg: "#eeeeee" },
    "punctuation.delimiter": { fg: "#eeeeee" },
    delimiter: { fg: "#eeeeee" },
    "string.special": { fg: "#7fd88f" },
    "string.special.key": { fg: "#e06c75" },
    "string.escape": { fg: "#56b6c2" },
    "function.builtin": { fg: "#56b6c2" },
    "variable.builtin": { fg: "#e5c07b" },
    constructor: { fg: "#e5c07b" },
    tag: { fg: "#e06c75" },
    attribute: { fg: "#f5a742" },
    label: { fg: "#9d7cd8" },
    embedded: { fg: md.text },
    "search.match": { fg: "#111111", bg: "#e5c07b" },
  }, renderer.nativeScene)
}
