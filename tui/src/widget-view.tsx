// Draws a resolved ChatGPT widget (see widgets.ts) with boxes, the way the
// web page lays it out: cards and bordered boxes, rows side by side, grid
// columns, colored chips, centered arrows. Nothing in it is executed.
import { For, Match, Show, Switch } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { color, EMPTY_BORDER } from "./theme"
import type { Widget } from "./widgets"

type Tag = Extract<Widget, { tag: string }>

const ICONS: Record<string, string> = {
  "arrow-down": "↓", "arrow-up": "↑", "arrow-left": "←", "arrow-right": "→", "arrow-down-up": "↕",
  "arrow-up-down": "↕", "check": "✓", "circle-check": "✓", "shield-check": "✓", "x": "✗", "x-circle": "✗",
  "warning": "⚠", "alert-triangle": "⚠", "info": "ℹ", "refresh-cw": "↻", "hard-drive": "▮",
  "server": "▮", "database": "▮", "clock": "◷", "calendar": "▦", "lock": "▣", "star": "★",
}
// Pictures that say nothing a terminal needs: left out.
const SKIP = new Set(["cite", "spacer", "image", "asyncimage", "svg", "progress"])

/** Theme color for a widget color name ("danger", "secondary", "#43866D"). */
function tone(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  if (/^#[0-9a-f]{3,8}$/i.test(value)) return value
  return ({
    danger: color.danger, error: color.danger, red: color.danger,
    success: color.success, green: color.success,
    warning: color.warning, orange: color.warning, yellow: color.warning,
    info: color.info, blue: color.info, primary: color.text,
    secondary: color.muted, muted: color.muted, tertiary: color.faint,
  } as Record<string, string>)[value]
}

const flex = (value: unknown) => (typeof value === "number" && value > 0 ? value : undefined)

/** **bold**, *italic* and `code` in widget text. */
function Inline(props: { text: string; fg?: string; bold?: boolean; italic?: boolean }) {
  const parts = () => props.text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/).filter(Boolean)
  const base = () => (props.bold ? TextAttributes.BOLD : 0) | (props.italic ? TextAttributes.ITALIC : 0)
  return (
    <text fg={props.fg ?? color.md.text} attributes={base() || undefined} wrapMode="word">
      <For each={parts()}>
        {(part) =>
          part.startsWith("**") ? <span style={{ fg: props.fg ?? color.text, attributes: TextAttributes.BOLD | base() }}>{part.slice(2, -2)}</span>
          : part.startsWith("`") ? <span style={{ fg: color.md.code }}>{part.slice(1, -1)}</span>
          : part.length > 2 && part.startsWith("*") ? <span style={{ attributes: TextAttributes.ITALIC | base() }}>{part.slice(1, -1)}</span>
          : part}
      </For>
    </text>
  )
}

/** All text in a subtree, for chips and badges. */
function plain(nodes: Widget[]): string {
  return nodes.map((node) => ("text" in node ? node.text : SKIP.has(node.tag) ? "" : node.tag === "icon" ? ICONS[String(node.attrs.name)] ?? "" : plain(node.children)))
    .filter(Boolean).join(" ").replace(/\*\*|`/g, "")
}

function Children(props: { nodes: Widget[] }) {
  return <For each={props.nodes}>{(node) => <Node node={node} />}</For>
}

/** A colored square of the web layout (a disk, a step): a short label on its background. */
function Chip(props: { node: Tag; background: string }) {
  // A disk glyph next to the disk's own label is noise: "▮ 1" is just "1".
  const label = () => {
    const text = plain(props.node.children)
    return text.replace(/^▮\s+(?=\S)/u, "") || "▮"
  }
  return (
    <box flexGrow={flex(props.node.attrs.flex) ?? 1} flexShrink={1} minWidth={3} backgroundColor={props.background} alignItems="center" paddingLeft={1} paddingRight={1}>
      <text fg="#ffffff" wrapMode="none" truncate>{label()}</text>
    </box>
  )
}

function Box(props: { node: Tag }) {
  const a = () => props.node.attrs
  const background = () => tone(a().background)
  const bordered = () => a().border !== undefined && a().border !== false
  const center = () => a().align === "center"
  return (
    <Show when={!(background() && !bordered())} fallback={<Chip node={props.node} background={background()!} />}>
      <box
        flexDirection="column"
        flexGrow={flex(a().flex)}
        flexBasis={flex(a().flex) ? 0 : undefined}
        flexShrink={1}
        minWidth={0}
        alignItems={center() ? "center" : undefined}
        border={bordered()}
        borderStyle="rounded"
        borderColor={color.border}
        paddingLeft={bordered() ? 1 : 0}
        paddingRight={bordered() ? 1 : 0}
      >
        <Children nodes={props.node.children} />
      </box>
    </Show>
  )
}

function Node(props: { node: Widget }) {
  const node = props.node
  if ("text" in node) return <Inline text={node.text} />
  const a = node.attrs
  if (SKIP.has(node.tag)) return null
  return (
    <Switch fallback={<box flexDirection="column" minWidth={0}><Children nodes={node.children} /></box>}>
      <Match when={node.tag === "card"}>
        <box flexDirection="column" border borderStyle="rounded" borderColor={color.border} paddingLeft={1} paddingRight={1} minWidth={0}>
          <Children nodes={node.children} />
        </box>
      </Match>
      <Match when={node.tag === "row"}>
        <box flexDirection="row" flexWrap="wrap" gap={1} minWidth={0}
          justifyContent={a.justify === "center" ? "center" : a.justify === "end" ? "flex-end" : a.justify === "between" ? "space-between" : undefined}
          alignItems={a.align === "center" ? "center" : undefined}>
          <Children nodes={node.children} />
        </box>
      </Match>
      <Match when={node.tag === "grid"}>
        <box flexDirection="row" gap={2} minWidth={0}>
          <For each={node.children}>
            {(child) => <box flexDirection="column" flexGrow={1} flexBasis={0} minWidth={0}><Node node={child} /></box>}
          </For>
        </box>
      </Match>
      <Match when={node.tag === "box"}><Box node={node} /></Match>
      <Match when={node.tag === "title"}><Inline text={plain(node.children)} fg={tone(a.color) ?? color.text} bold /></Match>
      <Match when={node.tag === "caption" || node.tag === "label"}><Inline text={plain(node.children)} fg={tone(a.color) ?? color.muted} /></Match>
      <Match when={node.tag === "text"}>
        <Inline text={node.children.map((child) => ("text" in child ? child.text : plain([child]))).join(" ")} fg={tone(a.color)} bold={a.weight === "bold" || a.weight === "semibold"} />
      </Match>
      <Match when={node.tag === "badge"}>
        <box backgroundColor={color.raisedMax} paddingLeft={1} paddingRight={1} flexShrink={0}>
          <text fg={tone(a.color) ?? color.text} wrapMode="none">{plain(node.children)}</text>
        </box>
      </Match>
      <Match when={node.tag === "icon"}>
        <Show when={ICONS[String(a.name)]}>
          <text fg={tone(a.color) === "#FFFFFF" ? color.text : tone(a.color) ?? color.muted} wrapMode="none">{ICONS[String(a.name)]}</text>
        </Show>
      </Match>
      <Match when={node.tag === "divider"}>
        <box height={1} border={["top"]} borderColor={color.border} customBorderChars={{ ...EMPTY_BORDER, horizontal: "─" }} />
      </Match>
      <Match when={node.tag === "checkbox"}>
        <Inline text={`${a.checked === true ? "☑" : "☐"} ${plain(node.children)}`} />
      </Match>
      <Match when={node.tag === "button"}>
        <text fg={color.agent} wrapMode="none">{`[${plain(node.children)}]`}</text>
      </Match>
      <Match when={node.tag === "segmented-control" || node.tag === "select" || node.tag === "tabs"}>
        <text wrapMode="word">
          <For each={Array.isArray(a.options) ? a.options : []}>
            {(option, index) => {
              const label = typeof option === "object" && option ? String((option as { label?: unknown }).label ?? "") : String(option)
              const value = typeof option === "object" && option ? (option as { value?: unknown }).value : option
              return <span style={{ fg: value === a.value ? color.text : color.muted, attributes: value === a.value ? TextAttributes.BOLD : 0 }}>{(index() ? " · " : "") + label}</span>
            }}
          </For>
        </text>
      </Match>
    </Switch>
  )
}

/** A widget block: the resolved tree from a ```chatgpt-widget fence. */
export function WidgetView(props: { tree: string }) {
  const nodes = (): Widget[] => {
    try { return JSON.parse(props.tree) } catch { return [] } // still streaming
  }
  return <box flexDirection="column" minWidth={0}><Children nodes={nodes()} /></box>
}
