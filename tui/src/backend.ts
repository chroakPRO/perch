// Talks to the existing Python service (daemon socket) and the chatgpt-web CLI.
// Nothing here logs request or response bodies.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export type Role = "user" | "assistant" | "system"
export interface Message {
  role: Role
  text: string
  /** Set on answers this window received: what answered and how long it took. */
  meta?: { model?: string; ms?: number; interrupted?: boolean }
}
export interface ConversationSummary {
  id: string
  title?: string
  update_time?: number | string
}
export interface Conversation {
  id: string
  title?: string
  model?: string
  messages: Message[]
}
export interface ModelState {
  selected: string | null
  options: string[]
  effort: string
  can_lower: boolean
  can_raise: boolean
  power: { min: number; max: number; value: number } | null
  levels?: string[] | null
}
export type StreamEvent =
  | { type: "status"; stage?: string }
  | { type: "delta"; text: string }
  | { type: "replace"; text: string }
  | { type: string; [key: string]: unknown }

const CLI = process.env.CHATGPT_WEB_BIN || join(homedir(), ".local/bin/chatgpt-web")

export function socketPath(): string {
  const runtime = process.env.XDG_RUNTIME_DIR
  if (runtime) return join(runtime, "chatgpt-web", "daemon.sock")
  return join("/tmp", `chatgpt-web-${process.getuid?.() ?? 0}`, "daemon.sock")
}

function dataRoot(): string {
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "chatgpt-web")
}

/** Visible user and assistant turns, as the Python TUI filters them. */
export function visibleMessages(raw: unknown): Message[] {
  if (!Array.isArray(raw)) return []
  const result: Message[] = []
  for (const message of raw) {
    if (!message || typeof message !== "object") continue
    const { role, text, content_type, channel, recipient } = message as Record<string, unknown>
    if (typeof text !== "string" || !text) continue
    const plain = content_type == null || content_type === "text"
    if (role === "user" && plain) result.push({ role, text })
    else if (role === "user" && content_type === "multimodal_text") result.push({ role, text: imageParts(text) })
    else if (
      role === "assistant" && plain &&
      (channel == null || channel === "commentary" || channel === "final") &&
      (recipient == null || recipient === "all")
    ) result.push({ role, text })
  }
  return result
}

/** A multimodal turn's text has one JSON line per image part; show a marker. */
function imageParts(text: string): string {
  return text.split("\n").map((line) => {
    if (!line.startsWith("{")) return line
    try { return JSON.parse(line)?.asset_pointer ? "[image]" : line } catch { return line }
  }).join("\n")
}

function toConversation(value: Record<string, unknown>): Conversation {
  return {
    id: String(value.id ?? ""),
    title: typeof value.title === "string" ? value.title : undefined,
    model: typeof value.model === "string" ? value.model : undefined,
    messages: visibleMessages(value.messages),
  }
}

/** The conversation the last window used, from the shared local cache. */
export function cachedConversation(id?: string): Conversation | null {
  try {
    let target = id
    if (!target) {
      const active = JSON.parse(readFileSync(join(dataRoot(), "active-conversation.json"), "utf8"))
      target = active?.conversation_id
    }
    if (!target || !/^[A-Za-z0-9_-]+$/.test(target)) return null
    const file = join(dataRoot(), "conversations", `${target}.json`)
    if (!existsSync(file)) return null
    return toConversation(JSON.parse(readFileSync(file, "utf8")))
  } catch {
    return null
  }
}

async function runCli(args: string[], timeoutMs = 90_000): Promise<string> {
  const child = Bun.spawn([CLI, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" })
  const timer = setTimeout(() => child.kill(), timeoutMs)
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  clearTimeout(timer)
  if (code !== 0) {
    throw new Error(stderr.trim().replace(/^chatgpt-web:\s*/, "") || `chatgpt-web ${args[0]} failed`)
  }
  return stdout
}

/** Start the daemon if needed (the CLI's status command does that). */
export async function ensureService(): Promise<void> {
  await runCli(["status"], 60_000)
}

/** Start the signed-in Chrome if needed and minimize its window. */
export async function ensureBrowser(): Promise<void> {
  await runCli(["browser"], 30_000)
}

export type Theme = "black" | "transparent"
/** full: the whole chat. answers: only ChatGPT's answers, for a small window. */
export type View = "full" | "answers"
export interface Settings { theme: Theme; view: View }
const SETTINGS_FILE = () => join(dataRoot(), "tui-settings.json")

/** Saved display settings; black and the full view unless changed. */
export function readSettings(): Settings {
  let saved: Record<string, unknown> = {}
  try {
    saved = JSON.parse(readFileSync(SETTINGS_FILE(), "utf8"))
  } catch {}
  return {
    theme: saved.theme === "transparent" ? "transparent" : "black",
    view: saved.view === "answers" ? "answers" : "full",
  }
}

export function saveSettings(change: Partial<Settings>): void {
  mkdirSync(dataRoot(), { recursive: true })
  writeFileSync(SETTINGS_FILE(), JSON.stringify({ ...readSettings(), ...change }) + "\n")
}

const LEVELS_FILE = () => join(dataRoot(), "thinking-levels.json")

function readLevels(): Record<string, string[]> {
  try {
    return JSON.parse(readFileSync(LEVELS_FILE(), "utf8"))
  } catch {
    return {}
  }
}

/** Read or change the model. Thinking level names are learned once per model. */
export async function model(conversationId: string | null, select = "", effort = ""): Promise<ModelState> {
  const known = readLevels()
  const args = ["model", "--select", select, "--effort", effort]
  if (conversationId) args.push("--conversation", conversationId)
  let state: ModelState = JSON.parse(await runCli(args))
  const name = state.selected ?? ""
  const count = state.power ? state.power.max - state.power.min + 1 : 0
  if (count && known[name]?.length !== count) {
    // The selection is already applied; this call only reads the level names.
    const probe = ["model", "--levels"]
    if (conversationId) probe.push("--conversation", conversationId)
    state = JSON.parse(await runCli(probe))
    if (state.levels?.length === count) {
      known[name] = state.levels
      await Bun.write(LEVELS_FILE(), JSON.stringify(known))
    }
  }
  state.levels = known[state.selected ?? ""] ?? state.levels ?? null
  return state
}

interface Connection {
  close(): void
}

/**
 * Send one request and half-close, as the daemon reads until EOF. node:net's
 * end() in Bun drops the reply, so this uses Bun.connect with shutdown().
 */
function open(
  request: object,
  handlers: { data(text: string): void; close(error?: Error): void },
): Connection {
  const decoder = new TextDecoder()
  let socket: { end(): void } | null = null
  let closed = false
  const finish = (error?: Error) => {
    if (closed) return
    closed = true
    handlers.close(error)
  }
  const payload = new TextEncoder().encode(JSON.stringify(request))
  let sent = 0
  const flush = (connection: { write(data: Uint8Array): number; shutdown(): void }) => {
    if (sent >= payload.length) return
    sent += Math.max(0, connection.write(payload.subarray(sent)))
    if (sent >= payload.length) connection.shutdown()
  }
  Bun.connect({
    unix: socketPath(),
    socket: {
      open(connection) {
        socket = connection
        flush(connection)
      },
      // write() takes only what the socket buffer holds (8 KB on macOS) and
      // drops the rest, so keep writing as it drains, then close our side.
      drain(connection) { flush(connection) },
      data(_connection, chunk) {
        handlers.data(decoder.decode(chunk, { stream: true }))
      },
      close() { finish() },
      error(_connection, error) { finish(error) },
      connectError(_connection, error) { finish(new Error(`${NOT_RUNNING} (${error.message})`)) },
    },
  }).catch((error: Error) => finish(new Error(`${NOT_RUNNING} (${error.message})`)))
  return {
    close() {
      socket?.end()
      finish()
    },
  }
}

const NOT_RUNNING = "The local ChatGPT service is not running"

/** Ping the daemon; start it if it is gone (it may have been restarted). */
async function ready(): Promise<void> {
  try {
    await rawRequest({ command: "ping" })
  } catch {
    await ensureService()
  }
}

async function request<T = Record<string, unknown>>(body: object): Promise<T> {
  try {
    return await rawRequest<T>(body)
  } catch (error) {
    if (!(error as Error).message.startsWith(NOT_RUNNING)) throw error
    await ensureService()
    return rawRequest<T>(body)
  }
}

async function rawRequest<T = Record<string, unknown>>(body: object): Promise<T> {
  let text = ""
  return new Promise((resolve, reject) => {
    open(body, {
      data(chunk) { text += chunk },
      close(error) {
        if (error) return reject(error)
        try {
          const response = JSON.parse(text)
          if (!response.ok) reject(new Error(response.error || "request failed"))
          else resolve(response.result as T)
        } catch {
          reject(new Error("The local ChatGPT service closed the connection"))
        }
      },
    })
  })
}

export async function listConversations(maximum = 50, offset = 0): Promise<ConversationSummary[]> {
  const result = await request<{ items?: ConversationSummary[] }>({ command: "list", maximum, offset })
  return Array.isArray(result.items) ? result.items : []
}

/** ChatGPT's own search over every conversation, paged by cursor. */
export async function searchConversations(
  query: string, cursor?: string | null,
): Promise<{ items: ConversationSummary[]; cursor: string | null }> {
  const result = await request<{ items?: any[]; cursor?: string | null }>({
    command: "search", query, ...(cursor ? { cursor } : {}),
  })
  const seen = new Set<string>()
  const items: ConversationSummary[] = []
  for (const item of result.items ?? []) {
    const id = item?.conversation_id ?? item?.id
    if (typeof id !== "string" || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title: item.title, update_time: item.update_time })
  }
  return { items, cursor: typeof result.cursor === "string" && result.cursor ? result.cursor : null }
}

export async function loadConversation(id: string): Promise<Conversation> {
  const result = await request<{ conversation?: Record<string, unknown> }>({
    command: "show_normalized", conversation_id: id,
  })
  return toConversation(result.conversation ?? { id })
}

export async function rename(id: string, title: string): Promise<void> {
  await request({ command: "rename", conversation_id: id, title })
}

export interface SendResult {
  conversationId: string
  title?: string
  model?: string
  finalText?: string
}

/** Final assistant text from the raw conversation the daemon returns. */
function finalAssistantText(conversation: any, previous: Set<string>): string | undefined {
  let text: string | undefined
  for (const message of conversation?.messages ?? []) {
    if (!message || previous.has(message.id) || message.author?.role !== "assistant") continue
    const parts = (message.content?.parts ?? []).filter((part: unknown) => typeof part === "string")
    if (parts.length) text = parts.join("\n")
  }
  return text
}

export interface SendHandle {
  done: Promise<SendResult>
  cancel(): void
}

export function send(
  conversationId: string | null,
  prompt: string,
  onEvent: (event: StreamEvent) => void,
  files: string[] = [],
): SendHandle {
  let cancelled = false
  let connection: Connection | null = null
  const done = ready().then(() => new Promise<SendResult>((resolve, reject) => {
    if (cancelled) return reject(new Error("Stopped"))
    let buffer = ""
    let result: any = null
    let failure: Error | null = null
    connection = open({ command: "send_stream", conversation_id: conversationId, prompt, attachments: [], files }, {
     data(chunk) {
      buffer += chunk
      let newline: number
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (!line.trim()) continue
        try {
          const message = JSON.parse(line)
          if (!message.ok) failure = new Error(message.error || "request failed")
          else if (message.event) onEvent(message.event)
          else if (message.result) result = message.result
        } catch {
          failure = new Error("The local ChatGPT service sent an invalid event")
        }
      }
     },
     close(error) {
      if (cancelled) return reject(new Error("Stopped"))
      if (error) failure = error
      if (failure) return reject(failure)
      if (!result) return reject(new Error("The response ended unexpectedly"))
      const conversation = result.conversation ?? {}
      resolve({
        conversationId: result.conversation_id ?? conversationId ?? "",
        title: typeof conversation.title === "string" ? conversation.title : undefined,
        model: typeof conversation.default_model_slug === "string" ? conversation.default_model_slug : undefined,
        finalText: finalAssistantText(conversation, new Set(result.previous_ids ?? [])),
      })
     },
    })
  }))
  return {
    done,
    cancel() {
      cancelled = true
      ;(connection as Connection | null)?.close()
    },
  }
}

export const STATUS_LABELS: Record<string, string> = {
  starting_service: "Starting local service",
  connecting: "Connecting",
  loading_conversation: "Opening conversation",
  generating_proof: "Preparing request",
  preparing_requirements: "Preparing request",
  evaluating_evidence: "Preparing request",
  finalizing: "Preparing request",
  waiting_response: "Thinking",
  refreshing_conversation: "Finishing",
  browser: "Sending",
}
